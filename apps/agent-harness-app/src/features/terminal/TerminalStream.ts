import type { AgentClient } from "@agent-harness/client-sdk";

import { decodeBase64, encodeBase64 } from "./Base64";
import { ACK_EVERY_CHARS, REATTACH_FIRST_MS, REATTACH_LONGEST_MS, TERMINAL_NOT_FOUND } from "./Constants";

// The output of one terminal into a screen, and the keys back. `terminals.attach` pushes base64 output with byte offsets: the stream keeps the offset
// after the last byte it wrote, so a dropped attach (a lagged socket, a reconnect) continues from there with nothing lost or doubled. A `gap` marker
// (the replay point fell out of the host's ring) clears the screen: the kept screen follows it. The screen's write callback counts what it has drawn and
// the stream tells the host about every `ackEvery` characters (`terminals.ack`), which is what lets the host pause a flooding pty.

/** The wire code of a failure: an `AgentError` has one, and so does the plain `{ code }` an in-process host throws. */
export const errorCode = (error: unknown): unknown => (typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined);

export type TerminalSink = {
  write(bytes: Uint8Array, done: () => void): void;
  /** The replay restarts: clear what is drawn. */
  reset(): void;
  /** The pty has another size (the host resized it, or another client owns the size): the grid follows, after what was written before. */
  resize(cols: number, rows: number): void;
};

export type StreamHandlers = {
  readonly sink: TerminalSink;
  /** The shell ended (the last screen stays). */
  readonly onExit: (exitCode: number | null) => void;
  /** The host does not know the terminal (it restarted, or it was closed elsewhere). */
  readonly onGone: () => void;
  /** An event arrived: the stream is live. */
  readonly onLive?: () => void;
  /** The host resized the pty (another client owns the size). */
  readonly onResized?: (cols: number, rows: number) => void;
};

export type TerminalStreamOptions = { readonly ackEvery?: number; readonly retryFirstMs?: number };

export type TerminalStream = {
  stop(): void;
  /** Type into the shell. */
  send(text: string): void;
  resize(cols: number, rows: number, intent: "claim" | "update"): void;
  /** The offset after the last byte written, or null before any output. */
  offset(): number | null;
};

export function startTerminalStream(client: AgentClient, id: string, handlers: StreamHandlers, options: TerminalStreamOptions = {}): TerminalStream {
  const ackEvery = options.ackEvery ?? ACK_EVERY_CHARS;
  const retryFirst = options.retryFirstMs ?? REATTACH_FIRST_MS;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let offset: number | null = null;
  let pending = 0;
  let finished = false;
  const ack = (): void => {
    if (pending > 0) {
      const chars = pending;
      pending = 0;
      client.terminals.ack({ id, chars }).catch(() => undefined);
    }
  };
  const drawn = (chars: number): void => {
    pending += chars;
    if (pending >= ackEvery) {
      ack();
    }
  };
  const attach = async (attempt: number): Promise<void> => {
    try {
      const stream = client.terminals.attach({ id, ...(offset === null ? {} : { after: String(offset) }), restore: "tail" }, { signal: abort.signal });
      for await (const event of stream) {
        attempt = 0;
        handlers.onLive?.();
        if (event.kind === "gap") {
          handlers.sink.reset();
        } else if (event.kind === "output") {
          const bytes = decodeBase64(event.dataB64);
          offset = event.offset + bytes.length;
          handlers.sink.write(bytes, () => drawn(bytes.length));
        } else if (event.kind === "resized") {
          handlers.sink.resize(event.cols, event.rows);
          handlers.onResized?.(event.cols, event.rows);
        } else {
          finished = true;
          ack();
          handlers.onExit(event.exitCode);
          return;
        }
      }
    } catch (error) {
      if (abort.signal.aborted) {
        return;
      }
      if (errorCode(error) === TERMINAL_NOT_FOUND) {
        finished = true;
        handlers.onGone();
        return;
      }
    }
    if (!finished && !abort.signal.aborted) {
      timer = setTimeout(() => void attach(attempt + 1), Math.min(REATTACH_LONGEST_MS, retryFirst * 2 ** Math.min(attempt, 6)));
    }
  };
  // The size also comes from `terminals.watch` (an `updated` change carries the pty's size): a `resized` event of the attach has the cursor of the output before it, and the
  // client's socket drops a notification at or below its last cursor, so that event never arrives. The initial `created` snapshot is skipped: it is the size of the start.
  const watchSize = async (): Promise<void> => {
    while (!finished && !abort.signal.aborted) {
      try {
        for await (const item of client.terminals.watch({}, { signal: abort.signal })) {
          const event = item as { change?: string; terminal?: { id?: string; cols?: number; rows?: number } };
          if (event.change === "updated" && event.terminal?.id === id && event.terminal.cols !== undefined && event.terminal.rows !== undefined) {
            handlers.sink.resize(event.terminal.cols, event.terminal.rows);
          }
        }
      } catch {
        // the socket dropped: watch again
      }
      await new Promise<void>((resolve) => setTimeout(resolve, retryFirst));
    }
  };
  void attach(0);
  void watchSize();
  return {
    stop: () => {
      abort.abort();
      clearTimeout(timer);
    },
    send: (text) => {
      client.terminals.input({ id, dataB64: encodeBase64(text) }).catch(() => undefined);
    },
    resize: (cols, rows, intent) => {
      // a client that does not own the size gets the owner's: the grid is the pty's, else the shell draws at columns the screen does not have
      client.terminals
        .resize({ id, cols, rows, intent })
        .then((got) => (got.owner ? undefined : handlers.sink.resize(got.cols, got.rows)))
        .catch(() => undefined);
    },
    offset: () => offset,
  };
}
