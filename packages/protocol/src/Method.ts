import type { z } from "zod";


export type Transport = "rest" | "ws" | "rest+ws";

export type HttpVerb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** JSON bodies use the same verbs in the SDK, REST adapter and OpenAPI. */
export const restHasJsonBody = (verb: string): boolean => verb === "POST" || verb === "PUT" || verb === "PATCH";

export type HostStatus = "EXISTS" | "EXTEND" | "NEW" | "SERVER";

export type RestRoute = {
  readonly verb: HttpVerb;
  readonly route: string;
};

export type RestBinding = RestRoute & {
  readonly status: 200 | 201 | 202;
  readonly alt?: readonly RestRoute[];
  readonly body?: "json" | "raw";
  readonly response?: "json" | "binary" | "ndjson";
  readonly safe?: boolean;
  readonly headers?: readonly string[];
  readonly query?: readonly string[];
};

export type StreamBinding = {
  readonly event: z.ZodType;
  readonly cursor: string;
  readonly replay: string;
  readonly sse: { readonly route: string };
};

export type MethodDef<P extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> = {
  readonly method: string;
  readonly transport: Transport;
  readonly rest?: RestBinding;
  readonly summary: string;
  readonly params: P;
  readonly result: R;
  readonly errors: readonly string[];
  readonly scope: string;
  readonly stream?: StreamBinding;
  readonly host: string;
  readonly hostStatus: HostStatus;
  readonly idempotent: boolean;
};

export function defineMethod<const D extends MethodDef>(definition: D): D {
  return definition;
}

export function methodsOf<const T extends readonly MethodDef[]>(definitions: T): { readonly [D in T[number] as D["method"]]: D } {
  return Object.fromEntries(definitions.map((definition) => [definition.method, definition])) as never;
}

export function routeParams(route: string): string[] {
  return [...route.matchAll(/\{([a-z_]+)\}/g)].map((match) => match[1]!);
}
