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
