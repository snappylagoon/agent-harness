import type { ApiCaller } from "./Auth";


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

export type WsRoute = "hello" | "refuse" | "serve" | "drop";

function assertNever(value: never, what = "value"): never {
  throw new Error(`unhandled ${what}: ${JSON.stringify(value)}`);
}

export const WS_START: WsConn = { kind: "unauthenticated" };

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
