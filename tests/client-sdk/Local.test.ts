import { describe, expect, test } from "bun:test";

import { AgentError, createClient, createLocalClient } from "@agent-harness/client-sdk/index";
import type { AgentClient } from "@agent-harness/client-sdk/index";
import { createFakeLocal, fail } from "@agent-harness/client-sdk/testing";

import { envelope, errorEnvelope, feedEnd, feedLine, routeOf, stubFetch } from "./Stubs";


const table: Record<string, (params: Record<string, unknown>) => unknown> = {
  "sessions.create": (params) => ({ id: "s1", session_type: params.session_type ?? "chat", created_at: "2026-12-02T09:30:00.000Z" }),
  "sessions.get": (params) => (params.session_id === "missing" ? { error: ["session_not_found", 404] } : { id: params.session_id, owner_id: "u1" }),
  "sessions.list": () => ({ items: [{ id: "s1", owner_id: "u1" }], next_cursor: null }),
  "turns.start": (params) => ({ turn_id: "t1", session_id: params.session_id, queued: false }),
  "files.delete": () => ({ deleted: true }),
  "usage.report": () => ({ total_cost: "0.01", input_cache_write_1h: 3 }),
};

const answer = (method: string, params: Record<string, unknown>): { data: unknown } | { code: string; status: number } => {
  const data = table[method]!(params) as { error?: [string, number] };
  return data.error === undefined ? { data } : { code: data.error[0], status: data.error[1] };
};

const restClient = (): AgentClient => {
  const stub = stubFetch((seen) => {
    const { def, params } = routeOf(seen);
    const result = answer(def.method, params);
    return "data" in result ? envelope(result.data) : errorEnvelope(result.status, result.code);
  });
  return createClient({ baseUrl: "http://host.test", token: "t", fetch: stub.fetch });
};

const localClient = (): AgentClient =>
  createLocalClient(async ({ method, params }) => {
    const result = answer(method, params);
    return "data" in result ? result.data : { ok: false, error: { code: result.code, message: result.code, details: null } };
  });

describe("local and REST clients agree", () => {
  test("session creation sends an option idempotency key beside the captured project", async () => {
    const seen: Record<string, unknown>[] = [];
    const client = createLocalClient(async ({ params }) => { seen.push(params); return {}; });
    await client.sessions.create({ project: "captured-project" }, { idempotencyKey: "same-attempt" });
    await client.sessions.create({ project: "captured-project" }, { idempotencyKey: "same-attempt" });
    await client.sessions.create({ project: "ordinary-project" });
    expect(seen.map((params) => [params.project, params.idempotency_key])).toEqual([["captured-project", "same-attempt"], ["captured-project", "same-attempt"], ["ordinary-project", undefined]]);
  });
  const calls: { name: string; call: (sdk: AgentClient) => Promise<unknown> }[] = [
    { name: "sessions.create", call: (sdk) => sdk.sessions.create({ sessionType: "chat" }) },
    { name: "sessions.get", call: (sdk) => sdk.sessions.get({ sessionId: "s1" }) },
    { name: "sessions.list", call: (sdk) => sdk.sessions.list({ limit: 5 }) },
    { name: "turns.start", call: (sdk) => sdk.turns.start({ sessionId: "s1", message: "hi" }) },
    { name: "files.delete", call: (sdk) => sdk.files.delete({ fileId: "f1" }) },
    { name: "a key with a digit", call: (sdk) => sdk.usage.report({}) },
  ];

  test.each(calls)("$name gives the same result", async ({ call }) => {
    expect(await call(localClient())).toEqual(await call(restClient()));
  });

  test("an error gives the same code on both", async () => {
    const [rest, local] = await Promise.all([restClient(), localClient()].map((sdk) => sdk.sessions.get({ sessionId: "missing" }).catch((caught: AgentError) => caught)));
    expect(rest).toBeInstanceOf(AgentError);
    expect(local).toBeInstanceOf(AgentError);
    expect((local as AgentError).code).toBe((rest as AgentError).code);
    expect((rest as AgentError).status).toBe(404);
    expect((local as AgentError).status).toBeNull();
  });

  test("wrong params are refused the same way before the dispatch is called", async () => {
    let calls = 0;
    const sdk = createLocalClient(async () => ++calls);
    expect(await sdk.sessions.list({ limit: 0 }).catch((caught: AgentError) => caught.code)).toBe("invalid_params");
    expect(calls).toBe(0);
  });
});

describe("the fake dispatch", () => {
  test("a scripted value is written in the SDK's camelCase and reaches the client unchanged", async () => {
    const { client, calls } = createFakeLocal({ "sessions.get": { session: { id: "s1", sessionType: "chat" } } });
    expect(await client.sessions.get({ sessionId: "s1" })).toMatchObject({ session: { id: "s1", sessionType: "chat" } });
    expect(calls[0]).toMatchObject({ method: "sessions.get", params: { session_id: "s1" } });
  });

  test("a function sees the params in camelCase; fail() is an AgentError with the code", async () => {
    const { client } = createFakeLocal({
      "sessions.get": (params) => (params.sessionId === "s1" ? { session: { id: "s1" } } : fail("session_not_found", "No such session", { session_id: params.sessionId })),
    });
    expect(await client.sessions.get({ sessionId: "s1" })).toMatchObject({ session: { id: "s1" } });
    const error = await client.sessions.get({ sessionId: "s2" }).catch((caught: AgentError) => caught);
    expect(error).toMatchObject({ code: "session_not_found", message: "No such session", details: { session_id: "s2" } });
  });

  test("a method with no script answers not_scripted", async () => {
    const { client } = createFakeLocal({});
    expect(await client.sessions.list().catch((caught: AgentError) => caught.code)).toBe("not_scripted");
  });

  test("validate: true refuses a scripted answer that does not match the result schema", async () => {
    const { client } = createFakeLocal({ "sessions.get": { session: { id: "s1" } } }, {}, { validate: true });
    expect(await client.sessions.get({ sessionId: "s1" }).catch((caught: AgentError) => caught.code)).toBe("script_invalid");
  });

  test("the caller reaches the dispatch: the client's default, or the call's own", async () => {
    const { client, calls } = createFakeLocal({ "meta.whoami": {} }, {}, { caller: { id: "u1" } });
    await client.meta.whoami();
    await client.meta.whoami({}, { caller: { id: "u2" } });
    expect(calls.map((call) => call.caller)).toEqual([{ id: "u1" }, { id: "u2" }]);
  });

  test("a stream replays after the cursor and ends at feed.end", async () => {
    const { client } = createFakeLocal(
      {},
      { "turns.follow": [1, 2, 3].map((seq) => ({ cursor: String(seq), event: feedLine(seq) })).concat([{ cursor: "4", event: feedEnd(4) }]) },
    );
    const seen: number[] = [];
    for await (const line of client.turns.follow({ sessionId: "s1", turnId: "t1", after: "2" })) {
      seen.push((line.e as { seq: number }).seq);
    }
    expect(seen).toEqual([3, 4]);
  });

  test("a stream with no subscribe function is unsupported", () => {
    expect(() => createLocalClient(async () => ({})).turns.follow({ sessionId: "s1", turnId: "t1" })).toThrow(AgentError);
  });

  test("an upload and a download go through the dispatch", async () => {
    const { client, calls } = createFakeLocal({
      "files.attach": { id: "f1", name: "a.txt" },
      "files.read": { body: new Uint8Array([104, 105]), contentType: "text/plain" },
    });
    const body = new Uint8Array([1]);
    await client.files.attach({ sessionId: "s1", name: "a.txt" }, body, { contentType: "text/plain" });
    expect(calls[0]).toMatchObject({ method: "files.attach", body, contentType: "text/plain" });
    const file = await client.files.read({ fileId: "f1" });
    expect(file).toMatchObject({ status: 200, contentType: "text/plain", contentLength: 2 });
    expect(await file.text()).toBe("hi");
  });

  test("skills.put sends previousName as previous_name", async () => {
    const seen: Record<string, unknown>[] = [];
    const client = createLocalClient(async ({ params }) => {
      seen.push(params);
      throw new Error("stop after the params");
    });
    await expect(client.skills.put({ name: "new-name", previousName: "old-name", skillMd: "---\nname: new-name\n---\nbody\n", files: {} })).rejects.toThrow("stop after the params");
    expect(seen[0]).toMatchObject({ name: "new-name", previous_name: "old-name", skill_md: "---\nname: new-name\n---\nbody\n", files: {} });
    expect(seen[0]).not.toHaveProperty("previousName");
  });
});
