import { METHOD_LIST, fromWire, toCamel, toWire } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";

import { AgentError, CLIENT_ERROR_CODES, toAgentError } from "./AgentError";
import type { AgentClient, CallOptions, EventStream, FileDownload, RawNotification, UploadBody, UploadOptions } from "./Types";
import { pluginCollection } from "./PluginData";

/** A subscription before the case mapping: its notifications as they came. */
export interface RawStream extends AsyncIterableIterator<RawNotification> {
  readonly cursor: string | null;
  close(): Promise<void>;
}

/** What a transport does for the client; the typed surface is built over it, so every transport has the same one. */
export interface Transport {
  readonly kind: "rest" | "local";
  /** One request and its answer: the wire `data`, or a `FileDownload` for a binary method. Throws an AgentError. */
  request(def: MethodDef, wire: Record<string, unknown>, options: UploadOptions, body?: UploadBody): Promise<unknown>;
  /** The lines of an `ndjson` answer, in wire spelling. */
  lines(def: MethodDef, wire: Record<string, unknown>, options: CallOptions): AsyncIterable<unknown>;
  /** A subscription. */
  subscribe(def: MethodDef, wire: Record<string, unknown>, options: CallOptions): RawStream;
  close(): Promise<void>;
}

/** Whether a feed event is the marker that ends a turn's feed. */
export function endsFeed(event: unknown): boolean {
  const inner = (event as { e?: { kind?: unknown } } | null)?.e;
  return inner?.kind === "feed.end";
}

/** A resume cursor: a positive integer string (an event's `seq`) as a number; null for "", "0" or an opaque one, which never move the resume point. */
export function numericCursor(cursor: string | null | undefined): number | null {
  if (typeof cursor !== "string" || !/^\d+$/.test(cursor)) {
    return null;
  }
  const value = Number(cursor);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** The loss marker of a watch or of a full queue: `{ kind: "gap", floor, head }`. */
export type GapMarker = { readonly kind: "gap"; readonly floor: number; readonly head: number };

/** The gap marker an event is, or null. A gap is never a duplicate and never has a schema of its own to pass. */
export function asGap(event: unknown): GapMarker | null {
  const gap = event as { kind?: unknown; floor?: unknown; head?: unknown } | null;
  return gap !== null && typeof gap === "object" && gap.kind === "gap" && typeof gap.floor === "number" && typeof gap.head === "number" ? (gap as GapMarker) : null;
}

type ByteSource = ReadableStream<Uint8Array> | Uint8Array | Blob;

export type DownloadParts = {
  readonly status: number;
  readonly contentType?: string | null;
  readonly contentLength?: number | null;
  readonly contentRange?: string | null;
  readonly body: ByteSource;
};

const toStream = (source: ByteSource): ReadableStream<Uint8Array> => {
  if (source instanceof Uint8Array) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(source);
        controller.close();
      },
    });
  }
  return source instanceof Blob ? (source.stream() as ReadableStream<Uint8Array>) : source;
};

/** A `FileDownload` over a stream, bytes or a blob. */
export function makeDownload(parts: DownloadParts): FileDownload {
  const body = toStream(parts.body);
  const buffer = async (): Promise<Uint8Array> => new Uint8Array(await new Response(body).arrayBuffer());
  const contentType = parts.contentType ?? null;
  const known = parts.body instanceof Uint8Array ? parts.body.byteLength : parts.body instanceof Blob ? parts.body.size : null;
  return {
    status: parts.status,
    contentType,
    contentLength: parts.contentLength ?? known,
    contentRange: parts.contentRange ?? null,
    body,
    bytes: buffer,
    blob: async () => new Blob([(await buffer()) as never], contentType === null ? undefined : { type: contentType }),
    text: async () => new TextDecoder().decode(await buffer()),
  };
}

/** SDK params to validated wire params; a mismatch is an `invalid_params` error and nothing is sent. */
export function prepare(def: MethodDef, params: unknown): Record<string, unknown> {
  const wire = toWire(def.params, params ?? {}) as Record<string, unknown>;
  const checked = def.params.safeParse(wire);
  if (!checked.success) {
    const issues = checked.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
    throw new AgentError({
      code: CLIENT_ERROR_CODES.invalidParams,
      message: `${def.method}: ${issues.map((issue) => `${issue.path || "params"}: ${issue.message}`).join("; ")}`,
      details: { issues },
    });
  }
  return wire;
}

function mapStream(def: MethodDef, raw: RawStream): EventStream<unknown> {
  const event = def.stream!.event;
  const stream: EventStream<unknown> = {
    get cursor() {
      return raw.cursor;
    },
    async next() {
      const item = await raw.next();
      if (item.done === true) {
        return { done: true, value: undefined };
      }
      // a gap marker is spelled the same in both cases and `turns.follow` has no schema for it: it passes as it is
      return { done: false, value: asGap(item.value.event) !== null ? item.value.event : fromWire(event, item.value.event) };
    },
    async return() {
      await raw.close();
      return { done: true, value: undefined };
    },
    close: () => raw.close(),
    [Symbol.asyncIterator]: () => stream,
  };
  return stream;
}

function operation(transport: Transport, def: MethodDef): (...args: unknown[]) => unknown {
  const rawBody = def.rest?.body === "raw";
  return (...args) => {
    const params = args[0];
    const body = rawBody ? (args[1] as UploadBody) : undefined;
    const options = ((rawBody ? args[2] : args[1]) ?? {}) as UploadOptions;
    if (def.stream !== undefined) {
      return mapStream(def, transport.subscribe(def, prepare(def, params), options));
    }
    if (def.rest?.response === "ndjson") {
      return (async function* lines() {
        for await (const line of transport.lines(def, prepare(def, params), options)) {
          yield fromWire(def.result, line);
        }
      })();
    }
    return (async () => {
      const data = await transport.request(def, prepare(def, params), options, body);
      return def.rest?.response === "binary" ? data : fromWire(def.result, data);
    })();
  };
}

/** The typed client over a transport: one function per method, nested by its dotted name (`sessions.create`, `turns.queue.list`). */
export function buildClient(transport: Transport): AgentClient {
  const byName = new Map<string, (...args: unknown[]) => unknown>();
  const client: Record<string, unknown> = {
    kind: transport.kind,
    call: (method: string, ...args: unknown[]) => {
      const fn = byName.get(method);
      if (fn === undefined) {
        throw new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: `Unknown method ${method}` });
      }
      return fn(...args);
    },
    close: () => transport.close(),
  };
  for (const def of METHOD_LIST) {
    const fn = operation(transport, def);
    byName.set(def.method, fn);
    const path = def.method.split(".").map(toCamel);
    let node = client;
    for (const segment of path.slice(0, -1)) {
      const next = (node[segment] ??= {}) as Record<string, unknown>;
      if (typeof next === "function") {
        throw new Error(`${def.method}: ${segment} is already a method`);
      }
      node = next;
    }
    const leaf = path[path.length - 1]!;
    if (leaf in node) {
      throw new Error(`${def.method}: ${leaf} is already taken`);
    }
    node[leaf] = fn;
  }
  const generated = client.pluginData as Record<string, unknown>;
  generated.collection = (plugin: string, name: string) => pluginCollection(generated as never, plugin, name);
  return client as AgentClient;
}

/** A raw stream over an async iterable of notifications (the in-process subscription). It ends after `feed.end`. */
export function rawStreamOf(iterable: AsyncIterable<RawNotification>, signal?: AbortSignal): RawStream {
  const iterator = iterable[Symbol.asyncIterator]();
  let cursor: string | null = null;
  let done = false;
  const finish = async (): Promise<void> => {
    if (!done) {
      done = true;
      await iterator.return?.();
    }
  };
  signal?.addEventListener("abort", () => void finish(), { once: true });
  const stream: RawStream = {
    get cursor() {
      return cursor;
    },
    async next() {
      if (done) {
        return { done: true, value: undefined };
      }
      try {
        const item = await iterator.next();
        if (item.done === true) {
          done = true;
          return { done: true, value: undefined };
        }
        // only a positive integer moves the resume point; a gap moves it to its head
        const gap = asGap(item.value.event);
        const next = gap === null ? numericCursor(item.value.cursor) : numericCursor(String(gap.head));
        if (next !== null && next >= (numericCursor(cursor) ?? 0)) {
          cursor = String(next);
        }
        if (endsFeed(item.value.event)) {
          done = true;
          void iterator.return?.();
        }
        return { done: false, value: item.value };
      } catch (error) {
        done = true;
        throw toAgentError(error);
      }
    },
    return: async () => {
      await finish();
      return { done: true, value: undefined };
    },
    close: finish,
    [Symbol.asyncIterator]: () => stream,
  };
  return stream;
}
