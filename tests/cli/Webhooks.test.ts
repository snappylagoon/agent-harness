import { describe, expect, test } from "bun:test";

import { EXIT } from "@agent-harness/cli";
import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";

// `agha webhooks`: the wire params of each command, the secret shown once, the delivery table.

const subscription = { id: "whk_1", url: "https://example.com/hook", eventTypes: ["turn.*"], secretRef: "secret:db:webhook_whk_1", enabled: true, disabledReason: null, createdAt: "2026-12-10T10:00:00.000Z" };
const delivery = { id: "dlv_1", subscriptionId: "whk_1", eventSeq: 3, eventId: "evt_3", attempt: 1, status: "delivered", statusCode: 200, durationMs: 12, error: null, nextAttemptAt: null, createdAt: "2026-12-10T10:00:01.000Z" };

const seen: Record<string, unknown> = {};
const record = (method: string, answer: unknown) => (_: unknown, request: { params: unknown }) => {
  seen[method] = request.params;
  return answer;
};
const script: Script = {
  "webhooks.list": record("list", { subscriptions: [subscription] }),
  "webhooks.create": record("create", { subscription, secret: "whsec_abc" }),
  "webhooks.delete": record("delete", {}),
  "webhooks.test": record("test", { delivery }),
  "webhooks.deliveries": record("deliveries", { deliveries: [delivery], next: "c2" }),
} as unknown as Script;

describe("webhooks", () => {
  test("ls prints the subscriptions", async () => {
    const ran = await cli(["webhooks", "ls", ...SERVER], { script });
    expect(ran.code).toBe(EXIT.ok);
    expect(ran.out).toContain("whk_1");
    expect(ran.out).toContain("turn.*");
  });

  test("add sends the patterns and prints the secret once", async () => {
    const ran = await cli(["webhooks", "add", "https://example.com/hook", "--type", "turn.*", "--type", "job.**", ...SERVER], { script });
    expect(ran.code).toBe(EXIT.ok);
    expect(seen["create"]).toEqual({ url: "https://example.com/hook", event_types: ["turn.*", "job.**"] });
    expect(ran.out).toContain("whsec_abc");
    expect((await cli(["webhooks", "ls", ...SERVER], { script })).out).not.toContain("whsec_abc");
  });

  test("add without --type is a usage error", async () => {
    expect((await cli(["webhooks", "add", "https://example.com/hook", ...SERVER], { script })).code).toBe(EXIT.usage);
  });

  test("rm --yes, test and deliveries use the id", async () => {
    expect((await cli(["webhooks", "rm", "whk_1", "--yes", ...SERVER], { script })).code).toBe(EXIT.ok);
    expect(seen["delete"]).toEqual({ id: "whk_1" });
    expect((await cli(["webhooks", "test", "whk_1", ...SERVER], { script })).out).toContain("delivered");
    const page = await cli(["webhooks", "deliveries", "whk_1", "--limit", "5", ...SERVER], { script });
    expect(seen["deliveries"]).toEqual({ id: "whk_1", limit: 5 });
    expect(page.out).toContain("next c2");
  });
});
