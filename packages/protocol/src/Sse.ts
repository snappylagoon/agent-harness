import { METHOD_LIST } from "./methods/index";
import type { MethodDef } from "./Method";

// The stream methods of the catalogue as Server-Sent Events (docs/API_SERVER.md, "Server-Sent Events"): one generic adaptor serves every
// method that has a `stream`. The route comes from the method's `stream.sse`; the ticket route is derived from it.

/** The server sends a comment line (`: ping`) after this many seconds of silence. */
export const SSE_PING_SECONDS = 15;
/** The `retry:` field of the first frame: how long a browser waits before it reconnects. */
export const SSE_RETRY_MS = 3000;
/** The comment written right after `retry:`: it flushes the headers and the first bytes, so a browser `EventSource` fires `open` at once. */
export const SSE_OPEN_COMMENT = ": open\n\n";
/** How long a stream ticket lives. A ticket is used once. */
export const STREAM_TICKET_TTL_SECONDS = 60;

/** The names of the frames the adaptor adds beside the events of the method. */
export const SseEventName = { Gap: "gap", Closed: "closed" } as const;
export type SseEventName = (typeof SseEventName)[keyof typeof SseEventName];

/** The suffix of the ticket route: `POST <route>/ticket`. */
export const SSE_TICKET_SUFFIX = "/ticket";

export type SseRoute = { readonly method: MethodDef; readonly route: string; readonly ticketRoute: string };

/** Every stream method with its SSE route and ticket route, derived from the catalogue. */
export function sseRoutes(): SseRoute[] {
  return METHOD_LIST.flatMap((method) =>
    method.stream === undefined ? [] : [{ method, route: method.stream.sse.route, ticketRoute: `${method.stream.sse.route}${SSE_TICKET_SUFFIX}` }],
  );
}
