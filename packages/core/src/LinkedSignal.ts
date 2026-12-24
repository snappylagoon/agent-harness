export type LinkedSignal = { readonly signal: AbortSignal; readonly dispose: () => void };

/**
 * One signal that aborts when any source aborts. Unlike `AbortSignal.any`, it keeps no link on a long-lived
 * source after `dispose()`: each source gets one `{ once: true }` listener that dispose removes.
 */
export function linkedSignal(...sources: readonly (AbortSignal | undefined)[]): LinkedSignal {
  const own = new AbortController();
  const live = sources.filter((source): source is AbortSignal => source !== undefined);
  const early = live.find((source) => source.aborted);
  if (early !== undefined) {
    own.abort(early.reason);
    return { signal: own.signal, dispose: () => undefined };
  }
  const listeners: [AbortSignal, () => void][] = [];
  const dispose = (): void => {
    for (const [source, listener] of listeners.splice(0)) source.removeEventListener("abort", listener);
  };
  for (const source of live) {
    const listener = (): void => {
      dispose();
      own.abort(source.reason);
    };
    listeners.push([source, listener]);
    source.addEventListener("abort", listener, { once: true });
  }
  return { signal: own.signal, dispose };
}
