import { expect, test } from "bun:test";
import { HARNESS_PREFIX, METHODS, METHOD_LIST, SHUTDOWN_PATH, Scope, routeParams } from "../src/transport";
import { toOpenApi } from "../src/generate/OpenApi";

test("all explicit REST adapters retain operation IDs, auth, parameters and response envelopes", () => {
  const document = toOpenApi() as { paths: Record<string, Record<string, any>> };
  const ids = new Set<string>();
  for (const method of METHOD_LIST) {
    if (method.rest === undefined) continue;
    for (const [position, route] of [method.rest, ...(method.rest.alt ?? [])].entries()) {
      const op = document.paths[route.route]![route.verb.toLowerCase()]!;
      expect(op.operationId).toBe(`${method.method.replaceAll(".", "_")}${position === 0 ? "" : `_${position + 1}`}`);
      expect(ids.has(op.operationId)).toBe(false);
      ids.add(op.operationId);
      expect(op["x-scope"]).toBe(method.scope);
      expect(op.security).toEqual(method.scope === Scope.Public ? [] : undefined);
      for (const name of routeParams(route.route)) expect(op.parameters).toContainEqual(expect.objectContaining({ name, in: "path", required: true }));
      if (method.rest.response === undefined || method.rest.response === "json") {
        expect(op.responses[String(method.rest.status)].content["application/json"].schema.required).toEqual(["ok", "data"]);
      }
      expect(op.responses["400"].content["application/json"].schema.$ref).toEndWith("ErrorEnvelope");
    }
  }
  expect(document.paths[SHUTDOWN_PATH]!.post.responses["202"].content["application/json"].schema.required).toEqual(["ok", "data"]);
});

test("session creation documents both existing 409 conflicts in current and saved OpenAPI", async () => {
  const codes = ["idempotency_key_taken", "session_being_made"];
  expect(METHODS["sessions.create"].errors).toEqual(expect.arrayContaining(codes));
  const snapshot = await Bun.file(new URL("../generated/openapi.json", import.meta.url)).json();
  for (const document of [toOpenApi(), snapshot] as any[]) {
    const conflict = document.paths[HARNESS_PREFIX + "/sessions"].post.responses["409"];
    expect(conflict["x-error-codes"]).toEqual(codes);
    expect(conflict.content["application/json"].schema.$ref).toBe("#/components/schemas/ErrorEnvelope");
  }
});
