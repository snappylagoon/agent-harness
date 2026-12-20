
export type OpenStream = (signal: AbortSignal) => Promise<AsyncIterable<unknown>>;

export async function* pump(open: OpenStream, outer?: AbortSignal): AsyncGenerator<unknown> {
  const controller = new AbortController();
  const forward = (): void => controller.abort(outer?.reason);
  if (outer?.aborted) {
    forward();
  }
  outer?.addEventListener("abort", forward, { once: true });
  try {
    const stream = await open(controller.signal);
    for await (const event of stream) {
      yield event;
    }
  } catch (error) {
    yield error instanceof Error ? error : new Error(String(error));
  } finally {
    outer?.removeEventListener("abort", forward);
    controller.abort();
  }
}
