import type { z } from "zod";

// What the catalogue says about one method (docs/specs/PROTOCOL_CATALOGUE.md, section 4). A method is declared once, here; the
// server routes, the SDK, the CLI, the OpenAPI document and the docs are derived from it.

export type Transport = "rest" | "ws" | "rest+ws";

export type HttpVerb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** `EXISTS`, `EXTEND`, `NEW` or `SERVER`: the status column of the catalogue's routing tables. */
export type HostStatus = "EXISTS" | "EXTEND" | "NEW" | "SERVER";

export type RestRoute = {
  readonly verb: HttpVerb;
  /** A route with `{param}` placeholders; every placeholder is a member of `params`. */
  readonly route: string;
};

export type RestBinding = RestRoute & {
  /** The success status: 200, 201, 202 or 206 (a file range). */
  readonly status: 200 | 201 | 202;
  /** Other routes of the same method (`turns.cancel` without a turn id, the message form of the feedback methods). */
  readonly alt?: readonly RestRoute[];
  /** The request body: JSON (default) or the raw bytes of a file (`files.attach`). */
  readonly body?: "json" | "raw";
  /** The response body: the envelope (default), file bytes (`files.read`) or one trace line per line (`traces.turn.read`). */
  readonly response?: "json" | "binary" | "ndjson";
  /** The method reads and changes nothing though it is a `POST` (it has a structured body). */
  readonly safe?: boolean;
  /** Request headers the method reads besides the standard ones (`Range`). */
  readonly headers?: readonly string[];
  /** Params written in the query of the URL instead of the body, where the verb would put them in the body (`files.attach` `name`). */
  readonly query?: readonly string[];
};

export type StreamBinding = {
  /** The `event` of each notification. */
  readonly event: z.ZodType;
  /** What the cursor of a notification is. */
  readonly cursor: string;
  /** Whether and how the subscription resumes (`after`). */
  readonly replay: string;
  /** The same stream as Server-Sent Events: a `GET` route under the harness prefix (`{param}` placeholders; the other params come from the query). Its ticket route is `<route>/ticket` (`sseRoutes`). */
  readonly sse: { readonly route: string };
};

export type MethodDef<P extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> = {
  /** The dotted name: `sessions.create`. */
  readonly method: string;
  readonly transport: Transport;
  /** Absent for a method that is `ws` only. */
  readonly rest?: RestBinding;
  readonly summary: string;
  /** The params in wire spelling (snake_case). A `{param}` of the route is a member. */
  readonly params: P;
  /** The `data` of the envelope (REST) or the `result` of the response frame (WebSocket). */
  readonly result: R;
  /** The codes the catalogue lists for the method (all are in the error table). */
  readonly errors: readonly string[];
  /** The scope a token needs (docs/PROTOCOL.md, "Scopes"). */
  readonly scope: string;
  /** For a subscription: what is pushed. */
  readonly stream?: StreamBinding;
  /** The host method that implements it, `NEW` when there is none, or `SERVER` when the server answers from its own state. */
  readonly host: string;
  readonly hostStatus: HostStatus;
  /** Whether repeating the call is harmless: a read, a safe `POST`, a call that takes an idempotency key, or one the catalogue calls idempotent. */
  readonly idempotent: boolean;
};

/** Declare a method. The type parameter keeps the literal name, so a registry is a typed record. */
export function defineMethod<const D extends MethodDef>(definition: D): D {
  return definition;
}

/** A domain file's methods as a record by dotted name. */
export function methodsOf<const T extends readonly MethodDef[]>(definitions: T): { readonly [D in T[number] as D["method"]]: D } {
  return Object.fromEntries(definitions.map((definition) => [definition.method, definition])) as never;
}

/** The names of the `{param}` placeholders of a route. */
export function routeParams(route: string): string[] {
  return [...route.matchAll(/\{([a-z_]+)\}/g)].map((match) => match[1]!);
}
