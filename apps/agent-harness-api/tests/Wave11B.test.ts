import { expect, test } from "bun:test";
import { DOCS_PATH, HARNESS_PREFIX, SWAGGER_PATH, WireErrorCode } from "@agent-harness/protocol/transport";
import type { IHost } from "@agent-harness/host";
import { handleDocumentation } from "../src/Documentation";
import { createDispatcher } from "../src/Dispatcher";
import { handleRest } from "../src/Rest";

const options = { jsonBytes: 1024, uploadBytes: 1024, corsOrigins: ["https://client.test"] };

test("raw OpenAPI and offline HTML are distinct read-only deliveries", async () => {
  const raw = handleDocumentation(new Request(`http://local${SWAGGER_PATH}`), options)!;
  expect(raw.headers.get("content-type")).toContain("application/json");
  const document = await raw.json();
  expect(document.openapi).toBe("3.1.0");
  expect(document).not.toHaveProperty("ok");
  const page = await handleDocumentation(new Request(`http://local${DOCS_PATH}`), options)!.text();
  expect(page).toContain(`href="${SWAGGER_PATH}"`);
  expect(page).not.toMatch(/<script|https?:\/\//);
  expect(handleDocumentation(new Request(`http://local${DOCS_PATH}`, { method: "POST" }), options)!.status).toBe(405);
  expect(handleDocumentation(new Request("http://local/other"), options)).toBeNull();
});

test.each([
  ["no identity", null, WireErrorCode.Unauthenticated],
  ["a read-only credential", { caller: { id: "reader", kind: "user" }, tenant: "one", scopes: ["sessions:read"] }, WireErrorCode.ForbiddenScope],
  ["a foreign tenant", { caller: { id: "writer", kind: "user" }, tenant: "two", scopes: ["*"] }, WireErrorCode.ForbiddenScope],
] as const)("mutation admission rejects %s before invoking the feature", async (_label, caller, code) => {
  let writes = 0;
  const host = { tenant: "one", createSession: async () => { writes++; } } as unknown as IHost;
  const dispatch = createDispatcher(host);
  const result = await dispatch({ method: "sessions.create", params: {}, caller: caller as never });
  expect(result).toMatchObject({ ok: false, error: { code } });
  expect(writes).toBe(0);
});

test("REST validation and error envelope use the dispatcher contract", async () => {
  let calls = 0;
  const host = {
    tenant: "one",
    authenticate: async () => ({ ok: true, caller: { id: "u", kind: "user" }, tenant: "one", scopes: ["*"] }),
    listSessions: async () => { calls++; },
  } as unknown as IHost;
  const response = await handleRest(new Request(`http://local${HARNESS_PREFIX}/sessions?limit=0`, { headers: { authorization: "Bearer fixture", "x-request-id": "wave11b" } }), {
    host, dispatch: createDispatcher(host), options, closing: () => false, peer: () => null,
  });
  expect(response.status).toBe(400);
  expect(response.headers.get("x-request-id")).toBe("wave11b");
  expect(await response.json()).toMatchObject({ ok: false, error: { code: WireErrorCode.InvalidParams } });
  expect(calls).toBe(0);
});

test("write scope does not bypass the host resource policy or change authenticated identity", async () => {
  const calls: unknown[] = [];
  const host = { tenant: "one", updateSession: async (input: unknown) => {
    calls.push(input);
    throw { code: "session_forbidden", message: "member is read only" };
  } } as unknown as IHost;
  const caller = { caller: { id: "reader", kind: "user" }, tenant: "one", scopes: ["sessions:write"] } as const;
  const result = await createDispatcher(host)({ method: "sessions.update", params: { session_id: "s1", title: "denied" }, caller: caller as never });
  expect(result).toMatchObject({ ok: false, status: 403, error: { code: "session_forbidden" } });
  expect(calls).toEqual([{ caller: caller.caller, sessionId: "s1", title: "denied" }]);
});
