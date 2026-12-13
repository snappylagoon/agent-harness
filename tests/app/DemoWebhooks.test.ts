import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { parsePatterns, stateLine } from "@agent-harness/app/features/settings/Webhooks";

const setup = () => createDemoBackend({ validate: true }).client;

describe("demo webhooks", () => {
  test("create answers the secret once; list never holds it", async () => {
    const client = setup();
    const created = await client.webhooks.create({ url: "https://example.com/hook", eventTypes: ["turn.*"] });
    expect(created.secret).toStartWith("whsec_");
    const listed = (await client.webhooks.list({})).subscriptions;
    expect(listed.map((one) => one.id)).toEqual([created.subscription.id]);
    expect(JSON.stringify(listed)).not.toContain(created.secret);
  });

  test("a url that is no http url, and an unknown id, are refused", async () => {
    const client = setup();
    await expect(client.webhooks.create({ url: "ftp://x", eventTypes: ["a.*"] })).rejects.toMatchObject({ code: "webhook_url_invalid" });
    await expect(client.webhooks.test({ id: "nope" })).rejects.toMatchObject({ code: "webhook_not_found" });
  });

  test("test makes a delivered row; update and delete change the list", async () => {
    const client = setup();
    const { subscription } = await client.webhooks.create({ url: "https://example.com/hook", eventTypes: ["turn.*"] });
    const { delivery } = await client.webhooks.test({ id: subscription.id });
    expect([delivery.status, delivery.statusCode]).toEqual(["delivered", 200]);
    expect((await client.webhooks.deliveries({ id: subscription.id })).deliveries).toHaveLength(1);
    expect((await client.webhooks.update({ id: subscription.id, enabled: false })).subscription.enabled).toBe(false);
    await client.webhooks.delete({ id: subscription.id });
    expect((await client.webhooks.list({})).subscriptions).toEqual([]);
  });
});

describe("the form's words", () => {
  test("patterns split on commas, spaces and lines", () => {
    expect(parsePatterns("turn.*, job.**\napproval.raised  ")).toEqual(["turn.*", "job.**", "approval.raised"]);
  });
  test.each([
    [{ enabled: true, disabledReason: null }, "On"],
    [{ enabled: false, disabledReason: null }, "Off"],
    [{ enabled: false, disabledReason: "5 failures" }, "Off: 5 failures"],
  ])("state %j", (hook, line) => {
    expect(stateLine(hook)).toBe(line);
  });
});
