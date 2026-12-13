import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { toJsonSchemaBundle } from "@agent-harness/protocol/generate/JsonSchema";
import { toOpenApi } from "@agent-harness/protocol/generate/OpenApi";
import { METHOD_LIST } from "@agent-harness/protocol/methods/index";
import { routeParams } from "@agent-harness/protocol/Method";
import { HARNESS_PREFIX, META_PATH, SHUTDOWN_PATH } from "@agent-harness/protocol/wire/Prefixes";

import { ROOT } from "../guards/SourceScan";

const read = (name: string): string => readFileSync(join(ROOT, "packages", "protocol", "generated", name), "utf8").replaceAll("\r\n", "\n");
const text = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

describe("the checked-in documents are up to date", () => {
  test("openapi.json", () => {
    expect(read("openapi.json") === text(toOpenApi()), "out of date: run bun run protocol:generate").toBe(true);
  });

  test("ws.schema.json", () => {
    expect(read("ws.schema.json") === text(toJsonSchemaBundle()), "out of date: run bun run protocol:generate").toBe(true);
  });
});

describe("the OpenAPI document", () => {
  const document = toOpenApi() as {
    openapi: string;
    paths: Record<string, Record<string, { "x-method": string; parameters: { name?: string; in?: string }[]; responses: Record<string, unknown> }>>;
    components: { securitySchemes: Record<string, unknown>; schemas: Record<string, unknown> };
  };
  // the server's own stop request is a route, not a method: it is checked apart
  const operations = Object.entries(document.paths)
    .filter(([path]) => path !== SHUTDOWN_PATH)
    .flatMap(([path, item]) => Object.entries(item).map(([verb, operation]) => ({ path, verb, operation })));

  test("POST the shutdown route is there as an operator route that is not a method", () => {
    const operation = document.paths[SHUTDOWN_PATH]!["post"] as unknown as { "x-scope": string; "x-method": unknown; responses: Record<string, unknown> };
    expect({ scope: operation["x-scope"], method: operation["x-method"], statuses: Object.keys(operation.responses) }).toEqual({ scope: "admin:operator", method: null, statuses: ["202", "401", "403"] });
  });

  test("3.1, with the bearer scheme and the two meta routes", () => {
    expect(document.openapi).toBe("3.1.0");
    expect(Object.keys(document.components.securitySchemes)).toEqual(["bearerAuth"]);
    expect(document.paths["/healthz"]).toBeDefined();
    expect(document.paths[META_PATH]).toBeDefined();
  });

  test("every path is under the harness prefix, except /healthz", () => {
    const outside = Object.keys(document.paths).filter((path) => path !== "/healthz" && !path.startsWith(`${HARNESS_PREFIX}/`));
    expect(outside).toEqual([]);
  });

  test("an operation per REST route of the catalogue (alternative routes included)", () => {
    const routes = METHOD_LIST.flatMap((method) => (method.rest === undefined ? [] : [method.rest, ...(method.rest.alt ?? [])]));
    expect(operations).toHaveLength(routes.length);
    expect(new Set(operations.map((entry) => entry.operation["x-method"])).size).toBe(METHOD_LIST.filter((method) => method.rest !== undefined).length);
  });

  test("every path placeholder is a path parameter, and every $ref resolves", () => {
    for (const { path, operation } of operations) {
      const declared = operation.parameters.filter((parameter) => parameter.in === "path").map((parameter) => parameter.name);
      expect(declared.sort()).toEqual(routeParams(path).sort());
    }
    const refs = [...JSON.stringify(document).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g)].map((match) => match[1]!);
    expect(refs.filter((name) => document.components.schemas[name] === undefined)).toEqual([]);
  });

  test("every operation has a success response and the 400 and 500 errors", () => {
    for (const { operation } of operations) {
      const statuses = Object.keys(operation.responses);
      expect(statuses.some((status) => status.startsWith("2"))).toBe(true);
      expect(statuses).toContain("400");
      expect(statuses).toContain("500");
    }
  });
});

describe("the JSON Schema bundle", () => {
  const bundle = toJsonSchemaBundle() as { $defs: Record<string, unknown>; "x-methods": Record<string, unknown> };

  test("names the frames, the control messages and the feed line, and the 11 methods with a WebSocket form", () => {
    for (const name of ["WsFrame", "WsRequest", "WsNotification", "AuthHello", "AuthOk", "Closed", "FeedLine"]) {
      expect(bundle.$defs[name]).toBeDefined();
    }
    expect(Object.keys(bundle["x-methods"])).toHaveLength(METHOD_LIST.filter((method) => method.transport !== "rest").length);
  });

  test("every $ref resolves", () => {
    const refs = [...JSON.stringify(bundle).matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/g)].map((match) => match[1]!);
    expect(refs.filter((name) => bundle.$defs[name] === undefined)).toEqual([]);
  });
});
