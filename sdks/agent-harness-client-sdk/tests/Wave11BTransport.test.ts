import { expect, test } from "bun:test";
import { createClient } from "../src/Rest";
import { createLocalClient } from "../src/Local";

test.each([null, true, 12, "unexpected", { ok: true }])("malformed success %j becomes a typed SDK error", async (body) => {
  const client = createClient({ baseUrl: "http://fixture", token: "fixture", fetch: async () => Response.json(body) });
  try {
    expect(await client.sessions.list().catch((error) => error)).toMatchObject({ code: "bad_response", status: 200 });
  } finally { await client.close(); }
});

test("aborting during token resolution prevents a fetch", async () => {
  const abort = new AbortController();
  let finish!: (value: string) => void;
  let calls = 0;
  const client = createClient({ baseUrl: "http://fixture", token: () => new Promise((resolve) => { finish = resolve; }), fetch: async () => { calls++; return Response.json({}); } });
  const result = client.sessions.list({}, { signal: abort.signal }).catch((error) => error);
  abort.abort();
  finish("fixture");
  expect(await result).toMatchObject({ code: "aborted" });
  expect(calls).toBe(0);
  await client.close();
});

test("local pre-abort has the same typed error as REST", async () => {
  let calls = 0;
  const client = createLocalClient(async () => { calls++; return {}; });
  expect(await client.sessions.list({}, { signal: AbortSignal.abort() }).catch((error) => error)).toMatchObject({ code: "aborted" });
  expect(calls).toBe(0);
});

test.each(["rest", "local"] as const)("%s rejects differing idempotency identities before dispatch", async (kind) => {
  let calls = 0;
  const client = kind === "rest"
    ? createClient({ baseUrl: "http://fixture", token: "fixture", fetch: async () => { calls++; return Response.json({}); } })
    : createLocalClient(async () => { calls++; return {}; });
  try {
    expect(await client.sessions.create({ idempotencyKey: "one" }, { idempotencyKey: "two" }).catch((error) => error)).toMatchObject({ code: "invalid_params" });
    expect(calls).toBe(0);
  } finally { await client.close(); }
});

test("closing a local client returns every owned stream once", async () => {
  let returned = 0;
  const client = createLocalClient(async () => ({}), { subscribe: () => ({ [Symbol.asyncIterator]: () => ({
    next: async () => ({ done: true as const, value: undefined }),
    return: async () => { returned++; return { done: true as const, value: undefined }; },
  }) }) });
  client.sessions.watch();
  client.sessions.watch();
  await client.close();
  await client.close();
  expect(returned).toBe(2);
});

test("aborting a local stream suppresses a late source value", async () => {
  const { rawStreamOf } = await import("../src/Client");
  const abort = new AbortController();
  let complete!: (value: IteratorResult<{ cursor: string; event: unknown }>) => void;
  let returns = 0;
  const stream = rawStreamOf({ [Symbol.asyncIterator]: () => ({
    next: () => new Promise((resolve) => { complete = resolve; }),
    return: async () => { returns++; return { done: true as const, value: undefined }; },
  }) }, abort.signal);
  const pending = stream.next();
  abort.abort();
  complete({ done: false, value: { cursor: "1", event: {} } });
  expect(await pending).toEqual({ done: true, value: undefined });
  expect(returns).toBe(1);
});

test("a pre-aborted local subscription never opens its source", async () => {
  let opened = 0;
  const client = createLocalClient(async () => ({}), { subscribe: () => { opened++; return { async *[Symbol.asyncIterator]() {} }; } });
  const stream = client.sessions.watch({}, { signal: AbortSignal.abort() });
  expect(await stream.next()).toEqual({ done: true, value: undefined });
  expect(opened).toBe(0);
  await client.close();
});
