import { routeParams, type MethodDef, type RestRoute } from "../Method";
import { METHOD_LIST } from "../methods/index";
import { ERROR_TABLE } from "../wire/Errors";
import { ErrorBody } from "../wire/Envelope";
import { HEADER_IDEMPOTENCY_KEY, HEADER_PROTOCOL_VERSION, HEADER_REQUEST_ID, PROTOCOL_VERSION, protocolRange } from "../wire/Version";
import { SHUTDOWN_PATH } from "../wire/Prefixes";
import { Scope } from "../Scopes";
import { convert, mergeDefs, type JsonSchema } from "./JsonSchema";

// The OpenAPI 3.1 document of the REST routes, from the catalogue: an operation per route of every method that has one (`rest` and
// `rest+ws`), its params as path, query, header and body, the envelope as the response, the error responses by status, the bearer
// scheme, `/healthz` and `/api/v1/harness/meta`. OpenAPI 3.1 is JSON Schema 2020-12, which is what zod writes, so the schemas are used as they
// come: named views under `components.schemas`.

const BASE = "#/components/schemas/";
const ref = (name: string): JsonSchema => ({ $ref: `${BASE}${name}` });

type Operation = Record<string, unknown>;

const tagOf = (method: string): string => method.split(".")[0]!;
const operationIdOf = (method: string, position: number): string => `${method.replaceAll(".", "_")}${position === 0 ? "" : `_${position + 1}`}`;

/** The members of a params schema as JSON Schema (`properties`, `required`), made from the whole object. */
function paramMembers(method: MethodDef): { properties: Record<string, JsonSchema>; required: string[]; defs: Record<string, JsonSchema> } {
  const { schema, defs } = convert(method.params, "input", BASE);
  return {
    properties: (schema["properties"] ?? {}) as Record<string, JsonSchema>,
    required: (schema["required"] ?? []) as string[],
    defs,
  };
}

const successResponse = (method: MethodDef, result: JsonSchema, status: number): Record<string, unknown> => {
  const rest = method.rest!;
  const description = status === 201 ? "Created" : status === 202 ? "Accepted: the work runs on" : "Success";
  if (rest.response === "binary") {
    return {
      "200": { description: "The bytes of the file", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
      "206": { description: "A byte range (Range request)", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
    };
  }
  if (rest.response === "ndjson") {
    return { "200": { description: "One trace line per line, in seq order", content: { "application/x-ndjson": { schema: result } } } };
  }
  return {
    [String(status)]: {
      description,
      content: { "application/json": { schema: { type: "object", properties: { ok: { const: true }, data: result }, required: ["ok", "data"] } } },
    },
  };
};

/** The error responses of a method: the statuses of its codes and of the protocol's own, with the codes in `x-error-codes`. */
function errorResponses(method: MethodDef, authenticated: boolean): Record<string, unknown> {
  const byStatus = new Map<number, Set<string>>();
  const put = (code: string): void => {
    const status = ERROR_TABLE[code]?.status ?? null;
    if (status !== null) {
      byStatus.set(status, (byStatus.get(status) ?? new Set()).add(code));
    }
  };
  put("invalid_params");
  if (authenticated) {
    put("unauthenticated");
    put("forbidden_scope");
  }
  put("internal_error");
  for (const code of method.errors) {
    put(code);
  }
  return Object.fromEntries(
    [...byStatus.entries()]
      .sort(([left], [right]) => left - right)
      .map(([status, codes]) => [
        String(status),
        {
          description: `Error: ${[...codes].sort().join(", ")}`,
          content: { "application/json": { schema: ref("ErrorEnvelope") } },
          "x-error-codes": [...codes].sort(),
        },
      ]),
  );
}

function operation(method: MethodDef, route: RestRoute, position: number, defs: Record<string, JsonSchema>): Operation {
  const rest = method.rest!;
  const { properties, required, defs: paramDefs } = paramMembers(method);
  const path = new Set(routeParams(route.route));
  const hasBody = route.verb === "POST" || route.verb === "PUT" || route.verb === "PATCH";
  const queryKeys = new Set(rest.query ?? []);
  const parameters: JsonSchema[] = [];
  const body: Record<string, JsonSchema> = {};
  const headers: JsonSchema[] = [];

  for (const [name, schema] of Object.entries(properties)) {
    if (name === "idempotency_key") {
      headers.push({ name: HEADER_IDEMPOTENCY_KEY, in: "header", required: false, schema, description: "Maps to the service's own idempotency key" });
    } else if (path.has(name)) {
      parameters.push({ name, in: "path", required: true, schema });
    } else if (!hasBody || queryKeys.has(name)) {
      parameters.push({ name, in: "query", required: required.includes(name), schema });
    } else {
      body[name] = schema;
    }
  }
  for (const header of rest.headers ?? []) {
    headers.push({ name: header, in: "header", required: false, schema: { type: "string" } });
  }
  parameters.push(...headers, { $ref: "#/components/parameters/ProtocolVersionHeader" });

  const result = convert(method.result, "output", BASE);
  mergeDefs(defs, result.defs);
  mergeDefs(defs, paramDefs);

  const op: Operation = {
    operationId: operationIdOf(method.method, position),
    summary: method.summary,
    tags: [tagOf(method.method)],
    "x-method": method.method,
    "x-transport": method.transport,
    "x-scope": method.scope,
    "x-host": method.host,
    "x-host-status": method.hostStatus,
    "x-idempotent": method.idempotent,
    parameters,
  };
  if (rest.safe === true) {
    op["x-safe"] = true;
  }
  if (method.scope === Scope.Public) {
    op["security"] = [];
  }
  if (rest.body === "raw") {
    op["requestBody"] = {
      required: true,
      description: "The raw bytes of the file; Content-Type is its media type; Content-Length is required",
      content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    };
  } else if (hasBody) {
    op["requestBody"] = {
      required: Object.keys(body).some((name) => required.includes(name)),
      content: {
        "application/json": {
          schema: { type: "object", properties: body, required: required.filter((name) => name in body), additionalProperties: false },
        },
      },
    };
  }
  op["responses"] = {
    ...successResponse(method, result.schema, rest.status),
    ...errorResponses(method, method.scope !== Scope.Public),
  };
  return op;
}

/** `POST /api/v1/harness/shutdown`: an operator route of the server, outside the method catalogue (no method, no WebSocket form). */
function shutdownOperation(): Operation {
  const described = (description: string): JsonSchema => ({ description, content: { "application/json": { schema: ref("ErrorEnvelope") } } });
  return {
    operationId: "server_shutdown",
    summary: "Stop the server gracefully: it answers 202 and then stops (new requests are refused shutting_down, requests in flight finish, the host is disposed)",
    tags: ["admin"],
    "x-scope": Scope.AdminOperator,
    "x-method": null,
    parameters: [{ $ref: "#/components/parameters/ProtocolVersionHeader" }],
    responses: {
      "202": {
        description: "The server is stopping",
        content: { "application/json": { schema: { type: "object", properties: { stopping: { const: true } }, required: ["stopping"] } } },
      },
      "401": described("unauthenticated"),
      "403": described("forbidden_scope"),
    },
  };
}

/** The OpenAPI 3.1 document of the REST routes. */
export function toOpenApi(): Record<string, unknown> {
  const defs: Record<string, JsonSchema> = {};
  const paths: Record<string, Record<string, Operation>> = {};
  for (const method of METHOD_LIST) {
    if (method.rest === undefined) {
      continue;
    }
    [{ verb: method.rest.verb, route: method.rest.route }, ...(method.rest.alt ?? [])].forEach((route, position) => {
      const item = (paths[route.route] ??= {});
      item[route.verb.toLowerCase()] = operation(method, route, position, defs);
    });
  }

  paths[SHUTDOWN_PATH] = { post: shutdownOperation() };

  const codes = Object.values(ERROR_TABLE)
    .filter((info) => info.status !== null)
    .map((info) => info.code)
    .sort();
  const errorBody = convert(ErrorBody, "output", BASE);
  mergeDefs(defs, errorBody.defs);

  return {
    openapi: "3.1.0",
    info: {
      title: "agent-harness API",
      version: String(PROTOCOL_VERSION),
      description:
        `REST routes of the protocol (docs/PROTOCOL.md). Protocol versions ${protocolRange.min} to ${protocolRange.max}. ` +
        "Generated from packages/protocol: do not edit. The WebSocket messages are in ws.schema.json.",
    },
    servers: [{ url: "/" }],
    security: [{ bearerAuth: [] }],
    tags: [...new Set(METHOD_LIST.filter((method) => method.rest !== undefined).map((method) => tagOf(method.method)))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", description: "A token the server resolves to a caller and a tenant" } },
      parameters: {
        ProtocolVersionHeader: {
          name: HEADER_PROTOCOL_VERSION,
          in: "header",
          required: false,
          schema: { type: "integer" },
          description: `The protocol version; absent means the server's. The server answers with the same header and an ${HEADER_REQUEST_ID} header.`,
        },
      },
      schemas: {
        ErrorCode: { type: "string", description: "A code of the error table that answers an HTTP status (docs/PROTOCOL.md)", "x-known-codes": codes },
        ErrorBody: { ...errorBody.schema, properties: { ...(errorBody.schema["properties"] as object), code: ref("ErrorCode") } },
        ErrorEnvelope: { type: "object", properties: { ok: { const: false }, error: ref("ErrorBody") }, required: ["ok", "error"] },
        ...defs,
      },
    },
  };
}

