import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

import { withTimeout } from "@agent-harness/core/Async";
import { lineClass } from "./Events";
import type { TraceEvent } from "./Events";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";

/**
 * The session trace: every event a turn emitted, as lines of JSON, kept outside the database.
 *
 * The **transcript** is what the model saw and said: rows, which the services read and a controller renders. The **trace**
 * is the full log of what happened, in order: the events the journal turns into rows, and the ones that are not rows at
 * all (a model request, a delta of a stream, a move of the graph, a budget check, a retry). It is for the person who has
 * to find out why a turn did what it did, and it has to exist even when the turn did not end well.
 *
 *     TraceWriter  an observer sink (never the commit sink: a trace cannot fail or slow a turn) that buffers one JSON line
 *                  per event and flushes numbered part objects to an `ITraceStore`
 *     ITraceStore  the port: `put`, `get`, `list`, `deletePrefix` over keys; the directory store (`LocalTraceStore`) here
 *     readTrace    the parts of a turn merged back into one stream in `seq` order
 *
 * **Layout.** `sessions/<sessionId>/<turnId>/<attempt>/<writer>-events-<NNNNN>.jsonl`. Numbered part objects, not one
 * multipart upload: a part is readable the moment it lands, so a process that is killed leaves everything flushed so far,
 * which is exactly the case a trace exists for. `writer` keeps two processes (the API, a runtime container, the sweeper)
 * from colliding on part numbers; `attempt` is the span of a turn that is resumed.
 *
 * **What it keeps.** The turn from its request to its response: the session layer's events (`Events.ts`) and the loop's,
 * in one `seq`. Not the model's deltas: a model call is its start and its end (`model.requested`, `model.generated`), and
 * the deltas are for a reader of the live feed. Their `seq` numbers are the gaps in a stored trace. A trace written before
 * this kept them in `-deltas-` parts, which `readTrace` still reads.
 *
 * **A line** is `{"v": 1, "c": "commit" | "observe" | "session", "e": <the event>}`; `e` is the event as it was emitted,
 * with its id (`<turnId>:<seq>`), kind, time and payload.
 *
 * **One object per turn** (`singleObject`, what the runtime writes): every flush appends to the same key,
 * `<prefix><writer>-events.jsonl`, at the size the writer knows it has, so a turn is one object however long it runs and
 * the buffer is freed at each flush. An object takes only so many appends (`MAX_APPENDS`): a longer turn goes on in
 * `-events-00001.jsonl`, and so on. A flush that
 * fails asks the store the object's size, so one that landed is not written twice.
 *
 * **Never breaks a turn.** Writing happens off the loop's path: a line is only appended to a buffer, and parts are flushed
 * by a background task. A store call is bounded by a timeout and tried twice; a part that cannot be written is dropped,
 * and the next part begins with a `trace.dropped` marker saying how many events were lost up to which `seq`. The buffer is
 * bounded too: past `maxBufferBytes` the oldest lines are dropped, so a store that is down cannot grow the process without
 * limit. A killed process loses at most the events of the last `flushSeconds`.
 *
 * **Redaction.** The trace holds what the transcript holds. `redact` (a function from a line to a line) is applied to
 * every line before it is buffered, for a deployment that must keep less in the trace than in the transcript.
 */

export const ROOT = "sessions";
export const DELTA_KIND = AiAgentEventKind.ModelDelta;
export const DROPPED = "trace.dropped";
/** An object takes only so many appends; a turn rolls on to the next before it. */
export const MAX_APPENDS = 9_000;
export const FORMAT = "jsonl";

/** Where trace parts live: keys and bytes. A key is a `/`-separated path; `list` and `deletePrefix` take a prefix. */
export interface ITraceStore {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  /** Every key under `prefix`, sorted. */
  list(prefix: string): Promise<string[]>;
  /** Remove every key under `prefix`; how many there were. */
  deletePrefix(prefix: string): Promise<number>;
  /** Write `data` at the end of `key`, which is `offset` bytes long now (0: it is made). Refuses another offset. */
  append(key: string, data: Uint8Array, offset: number): Promise<void>;
  /** How many bytes `key` holds; null when it is not there. */
  size(key: string): Promise<number | null>;
}

/** What a deployment gives the session services to keep traces: a store, and how it is written to. */
export type TraceSettings = {
  readonly store: ITraceStore;
  /** Who writes: `api`, or `harness` in a runtime container. */
  readonly writer?: string;
  readonly flushBytes?: number;
  /** The most a killed process loses. */
  readonly flushSeconds?: number;
  readonly maxBufferBytes?: number;
  readonly putTimeout?: number;
  readonly redact?: ((line: string) => string) | null;
  /** False: this process keeps the span in the manifest and writes no part (the runtime writes it). */
  readonly write?: boolean;
  /** Append to one object for the turn instead of numbered parts. */
  readonly singleObject?: boolean;
};

/** A trace settings value with its defaults read. */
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

/** A writer for the turn's span `prefix`, with these settings. */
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

/**
 * Remove the trace objects under `prefix` (one of the `tracePrefixes` `deleteSession` returned), after its transaction committed. Best effort:
 * objects that outlive a failure here stay in the store.
 */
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

/** A turn's span: `sessions/<session>/<turn>/<attempt>/`. A span says, for good, where its trace is. */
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

/** A store in a directory: a trace kept on one machine, and what a process that is killed leaves for another to read. */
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
    // a reader never sees half a part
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
  /** Events written (and not dropped). */
  readonly events: number;
  readonly bytes: number;
  readonly parts: number;
  /** Events lost: a store that failed, or a buffer that overflowed. */
  readonly dropped: number;
  readonly peakBufferedBytes: number;
  /** The highest `seq` written. */
  readonly lastSeq: number;
  /** The turn's object, in single-object mode. */
  readonly key: string | null;
};

export type TraceWriterOptions = {
  /** Who writes: `api`, or `harness` in a runtime container. */
  readonly writer?: string;
  readonly flushBytes?: number;
  readonly flushSeconds?: number;
  readonly maxBufferBytes?: number;
  readonly putTimeout?: number;
  readonly redact?: ((line: string) => string) | null;
  readonly singleObject?: boolean;
  readonly maxAppends?: number;
};

/** The `seq` of a buffered line, for a marker that says how far the loss reached; 0 when it cannot be read. */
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

/**
 * An observer sink: `run.onEvent(writer.sink)`, then `await writer.close()` once the loop has ended.
 *
 * `write` only formats and appends, so it adds microseconds to an event and never waits on the store.
 */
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
  // the bytes the turn's object holds, in single-object mode
  private offset = 0;
  // the appends the turn's current object holds
  private appends = 0;
  // which object of the turn is current: 0 is the first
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
  }

  /** The sink to hand to the run: `run.onEvent(writer.sink)`. */
  readonly sink = async (event: TraceEvent): Promise<void> => {
    this.write(event);
  };

  write(event: TraceEvent): void {
    // a delta is for a reader of the live feed: the trace keeps the ends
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
      // a trace never keeps a process alive
      (this.ticker as { unref?: () => void }).unref?.();
    }
    if (this.buffered >= this.flushBytes) {
      this.kick();
    }
  }

  private bucket(name: string): string[] {
    return this.buffers.get(name) as string[];
  }

  /** Past the cap the oldest lines go, from the larger buffer: a store that is down must not grow the process. */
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
        // a trace is best effort: whatever the store did, the turn goes on
        console.debug(`trace part ${key} not written (attempt ${attempt})`, error);
        continue;
      }
      this.events += lines.length;
      this.bytes += data.length;
      this.parts += 1;
      return;
    }
    console.warn(`trace part ${key} dropped after 2 attempts (${lines.length} lines): the store refused or timed out`);
    // the next part says so
    this.dropped += lines.length;
    this.droppedThrough = Math.max(this.droppedThrough, ...lines.map(seqOf));
  }

  /** The turn's first object; a long turn rolls on to `-events-00001.jsonl`, and so on. */
  get key(): string {
    return `${this.prefix}${this.writer}-events.jsonl`;
  }

  private get currentKey(): string {
    if (this.object === 0) {
      return this.key;
    }
    return `${this.prefix}${this.writer}-events-${String(this.object).padStart(5, "0")}.jsonl`;
  }

  /**
   * One object for the turn: `data` goes at its end. A failed append may have landed (a timeout), so the next try asks
   * the object's size first: bytes already there are not written twice.
   */
  private async appendLines(lines: string[], data: Uint8Array): Promise<void> {
    // the store caps the appends one object takes: go on in the next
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
        // a trace is best effort: whatever the store did, the turn goes on
        console.debug(`trace ${key} not appended (attempt ${attempt})`, error);
        let held: number | null;
        try {
          held = await withTimeout(this.putTimeout, () => this.store.size(key));
        } catch {
          held = null;
        }
        if (held === this.offset + data.length) {
          // it landed after all
          landed = true;
          break;
        }
        if (held !== null) {
          // another writer, or a partial one: go on from what the store has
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

  /** Flush what is left, bounded by the store timeout, and stop. Safe to call twice. */
  async close(): Promise<TraceStats> {
    if (!this.closed) {
      this.closed = true;
      if (this.ticker !== null) {
        clearInterval(this.ticker);
      }
      if (this.flushing !== null) {
        try {
          await this.flushing;
        } catch {
          // best effort
        }
      }
      try {
        await this.flush();
      } catch {
        // best effort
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

// reading

/**
 * A writer's objects in the order written: by attempt, then within it the turn's first object (no number) before `-00001`,
 * `-00002`, ... which sort by number.
 */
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

/** One line of a trace as stored: `{ v, c, e }`, and `e` the event as it was emitted. */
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

/**
 * The parts under `prefix` as one stream in `seq` order: each writer's events, and its deltas unless left out, merged. A
 * part that cannot be read stops the stream at it, with the error.
 */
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
    // `events.jsonl` and `events-00001.jsonl` are one stream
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
