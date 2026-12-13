/** The small async primitives the packages share: a lock, a promise settled from outside, and a deadline. */

/** A mutual-exclusion lock: `run` holds it for the duration of `work`; callers go one at a time, in the order they asked. */
export class AsyncLock {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release: () => void = () => undefined;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
}

export type Deferred<T = void> = { readonly promise: Promise<T>; readonly resolve: (value: T) => void };

/** A promise and the function that resolves it. */
export function deferred<T = void>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** What `withTimeout` rejects with when the deadline passes first, unless the caller names its own error. */
export class TimedOut extends Error {
  constructor(seconds: number) {
    super(`no answer in ${seconds} s`);
    this.name = "TimedOut";
  }
}

/**
 * `run`'s result, or a rejection with `onTimeout()` (default `TimedOut`) once `seconds` pass. The `signal` run is given is
 * aborted at the deadline, so work that listens stops; work that does not is left running, its result ignored. The timer is
 * always cleared.
 */
export async function withTimeout<T>(
  seconds: number,
  run: (signal: AbortSignal) => PromiseLike<T>,
  onTimeout: () => Error = () => new TimedOut(seconds),
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(onTimeout());
    }, seconds * 1000);
  });
  try {
    return await Promise.race([run(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}
