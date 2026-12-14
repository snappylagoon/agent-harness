import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HARNESS_PREFIX, HOOKS_PREFIX } from "@agent-harness/protocol";
import { externalEventType } from "@agent-harness/event-bus";
import { INBOUND_MAX_BODY_BYTES, InboundHeader, sign } from "@agent-harness/webhooks";

import { ANN, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// POST /api/v1/hooks/<name>: a signed body reaches the bus with no bearer token; every other route keeps its auth.

let running: Running;
let secret: string;

beforeAll(async () => {
  running = await startServer({ secrets: {}, secretMasterKey: async () => "cd".repeat(32) });
  const made = await call(running, "POST", `${HARNESS_PREFIX}/webhooks/inbound`, { body: { name: "github" } });
  expect(made.status).toBe(200);
  secret = made.json.data.secret;
});
afterAll(cleanup);

/** A delivery to the hook, signed with `key` as the sender would; `at` moves the timestamp (seconds). */
async function post(body: string, over: { id?: string; at?: number; key?: string; name?: string } = {}): Promise<Response> {
  const id = over.id ?? crypto.randomUUID();
  const timestamp = Math.floor(Date.now() / 1000) + (over.at ?? 0);
  return await fetch(`${running.url}${HOOKS_PREFIX}/${over.name ?? "github"}`, {
    method: "POST",
    headers: {
      [InboundHeader.Id]: id,
      [InboundHeader.Timestamp]: String(timestamp),
      [InboundHeader.Signature]: await sign(over.key ?? secret, id, timestamp, body),
    },
    body,
  });
}

describe("POST /api/v1/hooks/<name>", () => {
  test("a signed delivery keeps its body on the internal bus without granting client tenant authority", async () => {
    const body = { action: "opened", tenant: "default" };
    const response = await post(JSON.stringify(body));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ok: true });
    const page = await (await running.host.bus()).read([externalEventType("github")], 0, 10);
    expect(page.events).toHaveLength(1);
    expect(page.events[0]).toMatchObject({ type: externalEventType("github"), source: "webhook:github", data: body });
    expect((await running.host.readEvents({ caller: ANN, types: [externalEventType("github")], after: 0, limit: 10 })).events).toEqual([]);
  });

  test("refusals: wrong secret, stale timestamp, unknown hook, oversize body", async () => {
    const wrong = "whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    expect((await post("{}", { key: wrong })).status).toBe(401);
    expect((await post("{}", { at: -400 })).status).toBe(401);
    expect((await post("{}", { name: "nobody" })).status).toBe(404);
    expect((await post("x".repeat(INBOUND_MAX_BODY_BYTES + 1))).status).toBe(413);
  });

  test("a repeated webhook-id is 409", async () => {
    const id = "same-id";
    expect((await post("{}", { id })).status).toBe(202);
    expect((await post("{}", { id })).status).toBe(409);
  });

  test("only POST is allowed on a hook", async () => {
    expect((await fetch(`${running.url}${HOOKS_PREFIX}/github`)).status).toBe(405);
  });

  test("the harness routes still need a token", async () => {
    expect((await call(running, "GET", `${HARNESS_PREFIX}/webhooks/inbound`, { token: null })).status).toBe(401);
    expect((await call(running, "GET", `${HARNESS_PREFIX}/webhooks/inbound`)).json.data.hooks.map((h: any) => h.name)).toEqual(["github"]);
  });
});
