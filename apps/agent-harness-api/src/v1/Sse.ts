
export const SSE_KEEP_ALIVE = ": keep-alive\n\n";
export const SSE_DONE = "data: [DONE]\n\n";
export const sseData = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`;

export type SseTimers = {
  readonly setInterval: (callback: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
};

export type SseOptions = {
  readonly keepAliveMs: number;
  readonly errorChunk: (error: unknown) => unknown;
  readonly onCancel?: () => void;
  readonly timers?: SseTimers;
};

const REAL_TIMERS: SseTimers = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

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
