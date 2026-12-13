import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { METHODS } from "@agent-harness/protocol";

import { ANN, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// webhooks.*: one call per method through the dispatcher, and the scopes webhooks:read and webhooks:write.

let running: Running;
let receiver: ReturnType<typeof Bun.serve>;
let target: string;

beforeAll(async () => {
  receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") });
  target = `http://127.0.0.1:${receiver.port}/hook`;
  running = await startServer({ secrets: {}, secretMasterKey: async () => "cd".repeat(32), webhooks: { allowHttpLoopback: true, resolver: async () => ["127.0.0.1"] } });
});
afterAll(async () => {
  await receiver.stop(true);
  await cleanup();
});

const as = (scopes: string[]) => ({ caller: ANN, tenant: "default", scopes });
const dispatch = async (method: string, params: Record<string, unknown>, scopes = ["*"]) => await running.server.dispatch({ method, params, caller: as(scopes) });

describe("webhooks.*", () => {
  test("every method answers through the dispatcher, the secret only from create", async () => {
    const created = await dispatch("webhooks.create", { url: target, event_types: ["session.*"] });
    expect(created).toMatchObject({ ok: true });
    const { subscription, secret } = (created as any).data;
    expect(secret).toStartWith("whsec_");
    expect(subscription).toMatchObject({ url: target, event_types: ["session.*"], enabled: true, disabled_reason: null });

    const listed = await dispatch("webhooks.list", {});
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect((listed as any).data.subscriptions.map((s: any) => s.id)).toEqual([subscription.id]);

    const updated = await dispatch("webhooks.update", { id: subscription.id, event_types: ["turn.*"] });
    expect((updated as any).data.subscription.event_types).toEqual(["turn.*"]);

    const tested = await dispatch("webhooks.test", { id: subscription.id });
    expect((tested as any).data.delivery).toMatchObject({ subscription_id: subscription.id, status: "delivered" });

    const deliveries = await dispatch("webhooks.deliveries", { id: subscription.id });
    expect((deliveries as any).data.deliveries).toHaveLength(1);

    expect(await dispatch("webhooks.delete", { id: subscription.id })).toMatchObject({ ok: true });
    expect(await dispatch("webhooks.test", { id: subscription.id })).toMatchObject({ ok: false, error: { code: "webhook_not_found" } });
  });

  test.each([
    ["webhooks.list", {}, "webhooks:read", "webhooks:write"],
    ["webhooks.create", { url: "https://example.com/h", event_types: ["**"] }, "webhooks:write", "webhooks:read"],
    ["webhooks.deliveries", { id: "x" }, "webhooks:read", "sessions:read"],
    ["webhooks.delete", { id: "x" }, "webhooks:write", "webhooks:read"],
  ])("%s needs %s, and %s is not enough", async (method, params, needed, other) => {
    expect((METHODS as Record<string, { scope: string }>)[method]!.scope).toBe(needed);
    expect(await dispatch(method, params, [other])).toMatchObject({ ok: false, error: { code: "forbidden_scope" } });
    expect(await dispatch(method, params, [needed])).not.toMatchObject({ error: { code: "forbidden_scope" } });
  });

  test("a refused url is webhook_url_invalid over REST (422 class), an unsafe address too", async () => {
    const response = await call(running, "POST", "/api/v1/harness/webhooks", { body: { url: "http://169.254.169.254/latest", event_types: ["**"] } });
    expect(response.json.error.code).toBe("webhook_url_invalid");
    expect((await call(running, "GET", "/api/v1/harness/webhooks", { token: "agha_reader_secret" })).json.error.code).toBe("forbidden_scope");
  });
});
