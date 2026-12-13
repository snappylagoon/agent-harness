import { isAgentError } from "@agent-harness/client-sdk";

import { flag } from "./Command";
import type { Context } from "./Command";
import { EXIT, classOf } from "./Exit";

/** One item of a followed stream. */
export type WatchEvent = { readonly cursor: string | null; readonly event: unknown };

export type WatchOptions = {
  /** A readable line for one event (default: the compact JSON of the event). */
  readonly human?: (event: unknown) => string;
  /** Stop (exit 0) after the event for which this is true, once it is printed. */
  readonly stopWhen?: (event: unknown, count: number) => boolean;
  /** Stop (exit 0) after this many milliseconds if the stream has not ended. */
  readonly timeoutMs?: number;
  /** The note written before a reconnect. */
  readonly onReconnect?: string;
  /** How many times a network failure is answered with a new stream from the last cursor (needs a stream factory; default 0). */
  readonly reconnectAttempts?: number;
};

/** For the commands that follow a feed: `--reconnect-attempts <n>` and `--no-reconnect`. */
export const WATCH_FLAGS = [
  flag("reconnect-attempts", "number", "Reconnect this many times when the connection drops", { value: "<n>" }),
  flag("no-reconnect", "boolean", "Do not reconnect: a dropped connection ends the command with exit 3"),
] as const;

/** A stream, or a factory that opens one from a cursor (needed to reconnect). */
type Source = AsyncIterable<WatchEvent> | ((cursor: string | null) => AsyncIterable<WatchEvent>);

const STOP = Symbol("stop");

/**
 * Prints a stream as it arrives: with `--json` one `{cursor,event}` line per event, else one readable line. Returns the exit code:
 * 0 when the stream ended or a stop condition was met, 130 on Ctrl+C, 3 when the connection failed for good; any other error is thrown.
 */
export async function watch(ctx: Context, source: Source, opts: WatchOptions = {}): Promise<number> {
  const { signal } = ctx.io;
  const human = opts.human ?? ((event: unknown) => JSON.stringify(event));
  let cursor: string | null = null;
  let count = 0;
  let attemptsLeft = typeof source === "function" ? (opts.reconnectAttempts ?? 0) : 0;
  const timer = opts.timeoutMs === undefined ? null : timeout(opts.timeoutMs);
  const stops: Promise<typeof STOP>[] = [];
  if (timer !== null) {
    stops.push(timer.promise);
  }
  if (signal !== undefined) {
    stops.push(aborted(signal));
  }
  try {
    for (;;) {
      const iterator: AsyncIterator<WatchEvent> = (typeof source === "function" ? source(cursor) : source)[Symbol.asyncIterator]();
      try {
        for (;;) {
          const next: IteratorResult<WatchEvent> | typeof STOP = await Promise.race([iterator.next(), ...stops]);
          if (next === STOP) {
            return signal?.aborted === true ? EXIT.interrupted : EXIT.ok;
          }
          if (next.done === true) {
            return EXIT.ok;
          }
          cursor = next.value.cursor ?? cursor;
          count += 1;
          ctx.io.stdout(`${ctx.json ? JSON.stringify({ cursor: next.value.cursor, event: next.value.event }) : human(next.value.event)}\n`);
          if (opts.stopWhen?.(next.value.event, count) === true) {
            return EXIT.ok;
          }
        }
      } catch (error) {
        const kind = classOf(error);
        if (kind === "interrupted") {
          return EXIT.interrupted;
        }
        if (kind !== "network") {
          throw error;
        }
        if (attemptsLeft <= 0) {
          ctx.note(`connection lost: ${isAgentError(error) ? error.message : String(error)}`);
          return EXIT.network;
        }
        attemptsLeft -= 1;
        ctx.note(opts.onReconnect ?? "connection lost, reconnecting");
      } finally {
        void Promise.resolve(iterator.return?.()).catch(() => undefined);
      }
    }
  } finally {
    timer?.clear();
  }
}

function timeout(ms: number): { promise: Promise<typeof STOP>; clear(): void } {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<typeof STOP>((resolve) => {
    handle = setTimeout(() => resolve(STOP), ms);
  });
  return { promise, clear: () => clearTimeout(handle) };
}

function aborted(signal: AbortSignal): Promise<typeof STOP> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(STOP);
    } else {
      signal.addEventListener("abort", () => resolve(STOP), { once: true });
    }
  });
}
