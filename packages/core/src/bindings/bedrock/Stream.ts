/**
 * Iterate the AWS SDK's event stream and stop the model when the consumer stops.
 *
 * The Python version pumped boto3's blocking stream from a worker thread. The JS SDK's stream is an async iterable
 * already, so what remains is the cancel rule: closing this iterator, or aborting the caller's signal, aborts the HTTP
 * request through an `AbortController`, which ends the read and tells Bedrock the client is gone.
 */

/** What an `open` callback receives: a signal that is aborted when the consumer stops early. */
export type OpenStream = (signal: AbortSignal) => Promise<AsyncIterable<unknown>>;

/**
 * Yield each event of the stream `open` returns. An error from opening or reading is delivered as the last item (an
 * `Error` instance), never thrown, so the caller classifies it the same way as one raised mid-stream.
 */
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
