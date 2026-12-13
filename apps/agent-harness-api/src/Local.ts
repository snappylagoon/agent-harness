import type { ApiCaller } from "./Auth";
import type { Dispatcher } from "./Dispatcher";
import { parseRange } from "./Rest";

// What an SDK's in-process client (`createLocalClient`) takes: a `dispatch` function and a `subscribe` function, over this app's dispatcher.
// The SDK's types are not imported (the app does not depend on it); the shapes are the ones docs/CLIENT_SDK.md names.

type LocalRequest = {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly caller?: unknown;
  readonly body?: unknown;
  readonly contentType?: string;
  readonly range?: string;
  readonly signal?: AbortSignal;
};

type LocalNotification = { readonly cursor: string; readonly event: unknown };

export type LocalTransport = {
  readonly dispatch: (request: LocalRequest) => Promise<unknown>;
  readonly subscribe: (request: Omit<LocalRequest, "body" | "contentType" | "range">) => AsyncIterable<LocalNotification>;
};

/**
 * `createLocalClient(transport.dispatch, { subscribe: transport.subscribe })`: every call as `caller` (a call may name its own), with no
 * network. Errors come back as the error envelope; a file download as `{ body, contentType, status, contentLength, contentRange }`; an
 * ndjson answer as its lines; a subscription as its notifications, ended at once by the client's `return()`.
 */
export function localTransport(dispatcher: Dispatcher, caller: ApiCaller): LocalTransport {
  const callerOf = (request: { readonly caller?: unknown }): ApiCaller => (request.caller as ApiCaller | undefined) ?? caller;
  return {
    async dispatch(request) {
      const range = parseRange(request.range === undefined ? null : request.range);
      const out = await dispatcher({
        method: request.method,
        params: request.params,
        caller: callerOf(request),
        ...(request.body === undefined ? {} : { body: request.body as Uint8Array | ReadableStream<Uint8Array> }),
        ...(request.contentType === undefined ? {} : { contentType: request.contentType }),
        ...(range === undefined ? {} : { range }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      if (!out.ok) {
        return { ok: false, error: out.error };
      }
      if (out.download !== undefined) {
        const { download } = out;
        return {
          body: download.stream,
          contentType: download.mediaType,
          status: out.status,
          contentLength: download.range === null ? download.size : download.range.end - download.range.start + 1,
          contentRange: download.range === null ? null : `bytes ${download.range.start}-${download.range.end}/${download.size}`,
        };
      }
      return out.lines ?? out.data;
    },
    subscribe(request) {
      const abort = new AbortController();
      request.signal?.addEventListener("abort", () => abort.abort(), { once: true });
      let events: AsyncGenerator<{ readonly cursor: string; readonly event: unknown }, void, undefined> | null = null;
      const iterator: AsyncIterator<LocalNotification> = {
        async next() {
          events ??= (await dispatcher.subscribe({ method: request.method, params: request.params, caller: callerOf(request), signal: abort.signal })).events;
          const next = await events.next();
          return next.done === true ? { done: true, value: undefined } : { done: false, value: { cursor: next.value.cursor, event: next.value.event } };
        },
        async return() {
          abort.abort();
          await events?.return(undefined).catch(() => undefined);
          return { done: true, value: undefined };
        },
      };
      return { [Symbol.asyncIterator]: () => iterator };
    },
  };
}
