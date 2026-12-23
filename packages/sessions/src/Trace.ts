import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

import { withTimeout } from "@agent-harness/core/Async";
import { CounterName, registerCounter } from "@agent-harness/core/Counters";
import { lineClass } from "./Events";
import type { TraceEvent } from "./Events";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";


export const ROOT = "sessions";
export const DELTA_KIND = AiAgentEventKind.ModelDelta;
export const DROPPED = "trace.dropped";
export const MAX_APPENDS = 9_000;
export const FORMAT = "jsonl";

export interface ITraceStore {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  list(prefix: string): Promise<string[]>;
  deletePrefix(prefix: string): Promise<number>;
  append(key: string, data: Uint8Array, offset: number): Promise<void>;
  size(key: string): Promise<number | null>;
}

export type TraceSettings = {
  readonly store: ITraceStore;
  readonly writer?: string;
  readonly flushBytes?: number;
  readonly flushSeconds?: number;
  readonly maxBufferBytes?: number;
  readonly putTimeout?: number;
  readonly redact?: ((line: string) => string) | null;
  readonly write?: boolean;
  readonly singleObject?: boolean;
};

export function traceSettings(settings: TraceSettings): Required<TraceSettings> {
  return {
    store: settings.store,
    writer: settings.writer ?? "api",
    flushBytes: settings.flushBytes ?? 64 * 1024,
    flushSeconds: settings.flushSeconds ?? 2.0,
    maxBufferBytes: settings.maxBufferBytes ?? 8 * 1024 * 1024,
    putTimeout: settings.putTimeout ?? 10.0,
    redact: settings.redact ?? null,
    write: settings.write ?? true,
    singleObject: settings.singleObject ?? false,
  };
}

export function traceWriterFor(settings: TraceSettings, prefix: string): TraceWriter {
  const given = traceSettings(settings);
  return new TraceWriter(given.store, prefix, {
    writer: given.writer,
    flushBytes: given.flushBytes,
    flushSeconds: given.flushSeconds,
    maxBufferBytes: given.maxBufferBytes,
    putTimeout: given.putTimeout,
    redact: given.redact,
    singleObject: given.singleObject,
  });
}

export async function purgeTrace(trace: TraceSettings | null | undefined, prefix: string | null): Promise<number> {
  if (trace === null || trace === undefined || prefix === null) {
    return 0;
  }
  try {
    return await trace.store.deletePrefix(prefix);
  } catch (error) {
    console.warn(`could not remove the trace under ${prefix}`, error);
    return 0;
  }
}

export function sessionPrefix(sessionId: string): string {
  return `${ROOT}/${sessionId}/`;
}

export function tracePrefix(sessionId: string, turnId: string, attempt: number = 1): string {
  return `${ROOT}/${sessionId}/${turnId}/${attempt}/`;
}

async function filesUnder(base: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    const path = join(base, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await filesUnder(path)));
    } else if (entry.isFile()) {
      found.push(path);
    }
  }
  return found;
}

export class LocalTraceStore implements ITraceStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private path(key: string): string {
    return join(this.root, ...key.split("/"));
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.part`;
    await writeFile(temporary, data);
    await rename(temporary, path);
  }

  async get(key: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.path(key)));
  }

  async list(prefix: string): Promise<string[]> {
    const files = await filesUnder(this.path(prefix.replace(/\/+$/, "")));
    return files
      .filter((path) => !path.endsWith(".part"))
      .map((path) => relative(this.root, path).split(sep).join("/"))
      .sort();
  }

  async deletePrefix(prefix: string): Promise<number> {
    const base = this.path(prefix.replace(/\/+$/, ""));
    const count = (await filesUnder(base)).length;
    await rm(base, { recursive: true, force: true });
    return count;
  }

  async append(key: string, data: Uint8Array, offset: number): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    const held = (await this.size(key)) ?? 0;
    if (held !== offset) {
      throw new Error(`${key} holds ${held} bytes, not ${offset}`);
    }
    await appendFile(path, data);
  }

  async size(key: string): Promise<number | null> {
    try {
      return (await stat(this.path(key))).size;
    } catch {
      return null;
    }
  }
}

export type TraceStats = {
  readonly events: number;
  readonly bytes: number;
  readonly parts: number;
  readonly dropped: number;
  readonly peakBufferedBytes: number;
  readonly lastSeq: number;
  readonly key: string | null;
};

export type TraceWriterOptions = {
  readonly writer?: string;
  readonly flushBytes?: number;
  readonly flushSeconds?: number;
  readonly maxBufferBytes?: number;
  readonly putTimeout?: number;
  readonly redact?: ((line: string) => string) | null;
  readonly singleObject?: boolean;
  readonly maxAppends?: number;
};

function seqOf(line: string): number {
  try {
    const parsed = JSON.parse(line) as { e?: { seq?: unknown } };
    const seq = Number(parsed.e?.seq);
    return Number.isInteger(seq) ? seq : 0;
  } catch {
    return 0;
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const openWriters = new Set<TraceWriter>();
registerCounter(CounterName.TraceOpenWriters, () => openWriters.size);
registerCounter(CounterName.TraceBufferedBytes, () => {
  let bytes = 0;
  for (const writer of openWriters) bytes += writer.bufferedBytes;
  return bytes;
});

export class TraceWriter {
  private readonly store: ITraceStore;
  private readonly prefix: string;
  private readonly single: boolean;
  private readonly maxAppends: number;
  private readonly writer: string;
  private readonly flushBytes: number;
  private readonly flushSeconds: number;
  private readonly maxBuffer: number;
  private readonly putTimeout: number;
  private readonly redact: ((line: string) => string) | null;
  private offset = 0;
  private appends = 0;
  private object = 0;
  private lastSeq = 0;
  private readonly buffers = new Map<string, string[]>([["events", []]]);
  private buffered = 0;
  private readonly numbers = new Map<string, number>([["events", 0]]);
  private dropped = 0;
  private droppedThrough = 0;
  private events = 0;
  private bytes = 0;
  private parts = 0;
  private peak = 0;
  private closed = false;
  private flushing: Promise<void> | null = null;
  private flushingDone = true;
  private ticker: ReturnType<typeof setInterval> | null = null;

  constructor(store: ITraceStore, prefix: string, options: TraceWriterOptions = {}) {
    this.store = store;
    this.prefix = prefix;
    this.single = options.singleObject ?? false;
    this.maxAppends = options.maxAppends ?? MAX_APPENDS;
    this.writer = options.writer ?? "api";
    this.flushBytes = options.flushBytes ?? 64 * 1024;
    this.flushSeconds = options.flushSeconds ?? 2.0;
    this.maxBuffer = options.maxBufferBytes ?? 8 * 1024 * 1024;
    this.putTimeout = options.putTimeout ?? 10.0;
    this.redact = options.redact ?? null;
    openWriters.add(this);
  }

  readonly sink = async (event: TraceEvent): Promise<void> => {
    this.write(event);
  };

  write(event: TraceEvent): void {
    if (this.closed || event.kind === DELTA_KIND) {
      return;
    }
    let line = `{"v":1,"c":"${lineClass(event)}","e":${JSON.stringify(event)}}\n`;
    if (this.redact !== null) {
      line = `${this.redact(line.replace(/\n$/, ""))}\n`;
    }
    this.bucket("events").push(line);
    this.buffered += line.length;
    this.peak = Math.max(this.peak, this.buffered);
    this.bound();
    if (this.ticker === null) {
      this.ticker = setInterval(() => {
        this.kick();
      }, this.flushSeconds * 1000);
      (this.ticker as { unref?: () => void }).unref?.();
    }
    if (this.buffered >= this.flushBytes) {
      this.kick();
    }
  }

  private bucket(name: string): string[] {
    return this.buffers.get(name) as string[];
  }

  private bound(): void {
    while (this.buffered > this.maxBuffer) {
      let name = "events";
      for (const [candidate, lines] of this.buffers) {
        if (lines.length > this.bucket(name).length) {
          name = candidate;
        }
      }
      const lines = this.bucket(name);
      const gone = lines.shift();
      if (gone === undefined) {
        return;
      }
      this.buffered -= gone.length;
      this.dropped += 1;
      this.droppedThrough = Math.max(this.droppedThrough, seqOf(gone));
    }
  }

  private kick(): void {
    if (this.flushingDone) {
      this.flushingDone = false;
      this.flushing = this.flush().finally(() => {
        this.flushingDone = true;
      });
    }
  }

  private async flush(): Promise<void> {
    for (const name of [...this.buffers.keys()]) {
      const lines = this.bucket(name);
      this.buffers.set(name, []);
      if (lines.length === 0) {
        continue;
      }
      this.buffered -= lines.reduce((sum, line) => sum + line.length, 0);
      await this.put(name, lines);
    }
  }

  private async put(name: string, given: string[]): Promise<void> {
    let lines = given;
    if (this.dropped > 0) {
      const marker = { kind: DROPPED, seq: this.droppedThrough, count: this.dropped };
      lines = [`{"v":1,"c":"marker","e":${JSON.stringify(marker)}}\n`, ...lines];
      this.dropped = 0;
    }
    const data = encoder.encode(lines.join(""));
    if (this.single) {
      await this.appendLines(lines, data);
      return;
    }
    const number = (this.numbers.get(name) ?? 0) + 1;
    this.numbers.set(name, number);
    const key = `${this.prefix}${this.writer}-${name}-${String(number).padStart(5, "0")}.jsonl`;
    for (const attempt of [1, 2]) {
      try {
        await withTimeout(this.putTimeout, () => this.store.put(key, data));
      } catch (error) {
        console.debug(`trace part ${key} not written (attempt ${attempt})`, error);
        continue;
      }
      this.events += lines.length;
      this.bytes += data.length;
      this.parts += 1;
      return;
    }
    console.warn(`trace part ${key} dropped after 2 attempts (${lines.length} lines): the store refused or timed out`);
    this.dropped += lines.length;
    this.droppedThrough = Math.max(this.droppedThrough, ...lines.map(seqOf));
  }

  get key(): string {
    return `${this.prefix}${this.writer}-events.jsonl`;
  }

  private get currentKey(): string {
    if (this.object === 0) {
      return this.key;
    }
    return `${this.prefix}${this.writer}-events-${String(this.object).padStart(5, "0")}.jsonl`;
  }

  private async appendLines(lines: string[], data: Uint8Array): Promise<void> {
    if (this.appends >= this.maxAppends) {
      this.object += 1;
      this.offset = 0;
      this.appends = 0;
    }
    const key = this.currentKey;
    let landed = false;
    for (const attempt of [1, 2]) {
      try {
        await withTimeout(this.putTimeout, () => this.store.append(key, data, this.offset));
      } catch (error) {
        console.debug(`trace ${key} not appended (attempt ${attempt})`, error);
        let held: number | null;
        try {
          held = await withTimeout(this.putTimeout, () => this.store.size(key));
        } catch {
          held = null;
        }
        if (held === this.offset + data.length) {
          landed = true;
          break;
        }
        if (held !== null) {
          this.offset = held;
        }
        continue;
      }
      landed = true;
      break;
    }
    if (!landed) {
      console.warn(`trace ${key} dropped after 2 attempts (${lines.length} lines): the store refused or timed out`);
      this.dropped += lines.length;
      this.droppedThrough = Math.max(this.droppedThrough, ...lines.map(seqOf));
      return;
    }
    this.offset += data.length;
    this.appends += 1;
    this.events += lines.length;
    this.bytes += data.length;
    this.parts += 1;
    this.lastSeq = Math.max(this.lastSeq, ...lines.map(seqOf));
  }

  async close(): Promise<TraceStats> {
    openWriters.delete(this);
    if (!this.closed) {
      this.closed = true;
      if (this.ticker !== null) {
        clearInterval(this.ticker);
      }
      if (this.flushing !== null) {
        try {
          await this.flushing;
        } catch {
        }
      }
      try {
        await this.flush();
      } catch {
      }
    }
    return {
      events: this.events,
      bytes: this.bytes,
      parts: this.parts,
      dropped: this.dropped,
      peakBufferedBytes: this.peak,
      lastSeq: this.lastSeq,
      key: this.single ? this.key : null,
    };
  }

  get bufferedBytes(): number {
    return this.buffered;
  }
}


function objectOrder(key: string): readonly [number, number, string] {
  const slash = key.lastIndexOf("/");
  const directory = slash < 0 ? "" : key.slice(0, slash);
  const name = slash < 0 ? key : key.slice(slash + 1);
  const attempt = directory.split("/").pop() ?? "";
  const stem = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name;
  const pieces = stem.split("-");
  const tail = pieces[pieces.length - 1] ?? "";
  const number = /^\d+$/.test(tail) && pieces[pieces.length - 2] === "events" ? Number(tail) : 0;
  return [/^\d+$/.test(attempt) ? Number(attempt) : 0, number, key];
}

function compareOrder(a: string, b: string): number {
  const left = objectOrder(a);
  const right = objectOrder(b);
  if (left[0] !== right[0]) {
    return left[0] - right[0];
  }
  if (left[1] !== right[1]) {
    return left[1] - right[1];
  }
  return left[2] < right[2] ? -1 : left[2] > right[2] ? 1 : 0;
}

export type TraceLine = { readonly v?: number; readonly c?: string; readonly e: Record<string, unknown> };

async function* linesOf(store: ITraceStore, keys: readonly string[]): AsyncGenerator<TraceLine, void, undefined> {
  for (const key of keys) {
    for (const line of decoder.decode(await store.get(key)).split(/\r?\n/)) {
      if (line.trim() !== "") {
        yield JSON.parse(line) as TraceLine;
      }
    }
  }
}

export async function* readTrace(
  store: ITraceStore,
  prefix: string,
  options: { readonly includeDeltas?: boolean } = {},
): AsyncGenerator<TraceLine, void, undefined> {
  const includeDeltas = options.includeDeltas ?? true;
  const streams = new Map<string, { writer: string; bucket: string; keys: string[] }>();
  for (const key of await store.list(prefix)) {
    const name = key.slice(key.lastIndexOf("/") + 1);
    const dash = name.indexOf("-");
    const writer = dash < 0 ? name : name.slice(0, dash);
    const rest = dash < 0 ? "" : name.slice(dash + 1);
    const first = rest.split("-", 1)[0] ?? "";
    const bucket = first.endsWith(".jsonl") ? first.slice(0, -".jsonl".length) : first;
    if (bucket === "deltas" && !includeDeltas) {
      continue;
    }
    const id = `${writer}\u0000${bucket}`;
    const held = streams.get(id);
    if (held === undefined) {
      streams.set(id, { writer, bucket, keys: [key] });
    } else {
      held.keys.push(key);
    }
  }
  const ordered = [...streams.values()].sort((a, b) =>
    a.writer === b.writer ? (a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1 : 0) : a.writer < b.writer ? -1 : 1,
  );
  const iterators = ordered.map((stream) => linesOf(store, [...stream.keys].sort(compareOrder)));
  const heads: { seq: number; index: number; line: TraceLine }[] = [];

  const advance = async (index: number): Promise<void> => {
    const next = await (iterators[index] as AsyncGenerator<TraceLine, void, undefined>).next();
    if (next.done === true) {
      return;
    }
    heads.push({ seq: Number(next.value.e["seq"] ?? 0), index, line: next.value });
  };

  for (let index = 0; index < iterators.length; index += 1) {
    await advance(index);
  }
  while (heads.length > 0) {
    let best = 0;
    for (let at = 1; at < heads.length; at += 1) {
      const candidate = heads[at] as (typeof heads)[number];
      const current = heads[best] as (typeof heads)[number];
      if (candidate.seq < current.seq || (candidate.seq === current.seq && candidate.index < current.index)) {
        best = at;
      }
    }
    const [head] = heads.splice(best, 1) as [(typeof heads)[number]];
    yield head.line;
    await advance(head.index);
  }
}
