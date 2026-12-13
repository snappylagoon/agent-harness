// Server-sent events for `/chat/completions` with `stream: true`: `data: <json>` frames, `: keep-alive` comment lines while the model is
// silent, then `data: [DONE]`. A failure after the stream began is one more chunk (the error shape of the spec), never a broken connection.

export const SSE_KEEP_ALIVE = ": keep-alive\n\n";
export const SSE_DONE = "data: [DONE]\n\n";
export const sseData = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`;

export type SseTimers = {
  readonly setInterval: (callback: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
};

export type SseOptions = {
  /** A comment line is sent when nothing was sent for this long. 0 or less: never. */
  readonly keepAliveMs: number;
  /** The chunk that tells the client the stream failed (the error shape of the spec). */
  readonly errorChunk: (error: unknown) => unknown;
  /** Called once when the client goes away (the model call is cancelled by the request's signal). */
  readonly onCancel?: () => void;
  readonly timers?: SseTimers;
};

const REAL_TIMERS: SseTimers = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/** The body of an SSE response over an iterator of chunks. */
export function sseBody(source: AsyncIterator<unknown>, options: SseOptions): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const timers = options.timers ?? REAL_TIMERS;
  let timer: unknown;
  let ended = false;
  let wrote = false;
  let out!: ReadableStreamDefaultController<Uint8Array>;

  const write = (text: string): void => {
    if (!ended) {
      out.enqueue(encoder.encode(text));
      wrote = true;
    }
  };
  const finish = (): void => {
    if (timer !== undefined) {
      timers.clearInterval(timer);
      timer = undefined;
    }
    if (!ended) {
      ended = true;
      out.close();
    }
  };
  async function pump(): Promise<void> {
    try {
      for (;;) {
        const next = await source.next();
        if (ended || next.done === true) {
          break;
        }
        write(sseData(next.value));
      }
    } catch (error) {
      write(sseData(options.errorChunk(error)));
    }
    write(SSE_DONE);
    finish();
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      out = controller;
      if (options.keepAliveMs > 0) {
        timer = timers.setInterval(() => {
          if (!wrote) {
            write(SSE_KEEP_ALIVE);
          }
          wrote = false;
        }, options.keepAliveMs);
      }
      void pump();
    },
    cancel() {
      ended = true;
      if (timer !== undefined) {
        timers.clearInterval(timer);
        timer = undefined;
      }
      options.onCancel?.();
      void Promise.resolve(source.return?.(undefined)).catch(() => undefined);
    },
  });
}

/** An iterator that yields `first` and then the rest of `iterator` (a first chunk was read to learn the generation id and to refuse before any byte). */
export function withFirst<T>(first: T, iterator: AsyncIterator<T>): AsyncIterator<T> {
  let given = false;
  return {
    next: async () => {
      if (!given) {
        given = true;
        return { done: false, value: first };
      }
      return await iterator.next();
    },
    return: async (value?: unknown) => (await iterator.return?.(value)) ?? { done: true, value: undefined },
  };
}
