import { METHOD_LIST } from "./methods/index";
import type { MethodDef } from "./Method";


export const SSE_PING_SECONDS = 15;
export const SSE_RETRY_MS = 3000;
export const SSE_OPEN_COMMENT = ": open\n\n";
export const STREAM_TICKET_TTL_SECONDS = 60;

export const SseEventName = { Gap: "gap", Closed: "closed" } as const;
export type SseEventName = (typeof SseEventName)[keyof typeof SseEventName];

export const SSE_TICKET_SUFFIX = "/ticket";

export type SseRoute = { readonly method: MethodDef; readonly route: string; readonly ticketRoute: string };

export function sseRoutes(): SseRoute[] {
  return METHOD_LIST.flatMap((method) =>
    method.stream === undefined ? [] : [{ method, route: method.stream.sse.route, ticketRoute: `${method.stream.sse.route}${SSE_TICKET_SUFFIX}` }],
  );
}
