import type { ApiCaller } from "./Auth";

// The state of one WebSocket connection, as a union with one transition function (`wsStep`) and one routing function (`wsRoute`).
// Ws.ts reads the phase after every await, so a socket that closed meanwhile never gets an answer, a subscription or an auth.ok.

export type WsConn =
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "authenticating" }
  | { readonly kind: "authenticated"; readonly caller: ApiCaller; readonly token: string }
  | { readonly kind: "closing" }
  | { readonly kind: "closed" };

export type WsConnEvent =
  | { readonly kind: "hello" }
  | { readonly kind: "authenticated"; readonly caller: ApiCaller; readonly token: string }
  | { readonly kind: "auth_failed" }
  | { readonly kind: "close" }
  | { readonly kind: "closed" };

/** What the server does with an incoming frame. */
export type WsRoute = "hello" | "refuse" | "serve" | "drop";

/** The compiler proves a switch covers every case; this is the runtime half. */
function assertNever(value: never, what = "value"): never {
  throw new Error(`unhandled ${what}: ${JSON.stringify(value)}`);
}

export const WS_START: WsConn = { kind: "unauthenticated" };

/** A frame in each phase: the first authenticates, one during the await is refused, an authenticated one is served, a dying socket's is dropped. */
export function wsRoute(conn: WsConn): WsRoute {
  switch (conn.kind) {
    case "unauthenticated":
      return "hello";
    case "authenticating":
      return "refuse";
    case "authenticated":
      return "serve";
    case "closing":
    case "closed":
      return "drop";
    default:
      return assertNever(conn, "connection phase");
  }
}

/** An event that does not apply to the phase leaves it as it is. */
export function wsStep(conn: WsConn, event: WsConnEvent): WsConn {
  switch (conn.kind) {
    case "closed":
      return conn;
    case "closing":
      return event.kind === "closed" ? { kind: "closed" } : conn;
    case "unauthenticated":
      switch (event.kind) {
        case "hello":
          return { kind: "authenticating" };
        case "authenticated":
        case "auth_failed":
          return conn;
        case "close":
          return { kind: "closing" };
        case "closed":
          return { kind: "closed" };
        default:
          return assertNever(event, "connection event");
      }
    case "authenticating":
      switch (event.kind) {
        case "authenticated":
          return { kind: "authenticated", caller: event.caller, token: event.token };
        case "auth_failed":
        case "close":
          return { kind: "closing" };
        case "closed":
          return { kind: "closed" };
        case "hello":
          return conn;
        default:
          return assertNever(event, "connection event");
      }
    case "authenticated":
      switch (event.kind) {
        case "close":
          return { kind: "closing" };
        case "closed":
          return { kind: "closed" };
        case "hello":
        case "authenticated":
        case "auth_failed":
          return conn;
        default:
          return assertNever(event, "connection event");
      }
    default:
      return assertNever(conn, "connection phase");
  }
}
