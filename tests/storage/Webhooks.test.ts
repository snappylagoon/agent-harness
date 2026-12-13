import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";

import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { databaseOf, DEFAULT_URL, openStorage } from "@agent-harness/storage/Storage";
import { type IWebhookStore, WebhookDeliveryStatus, type WebhookDeliveryRecord, type WebhookSubscriptionRecord } from "@agent-harness/storage/Webhooks";
import { ON_SERVER } from "../db/support";

const dir = mkdtempSync(join(tmpdir(), "agh-webhooks-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // a temp folder: left for the OS
  }
});

const STORAGE_URL = process.env["STORAGE_URL"] ?? "";
const SCHEME = databaseOf(STORAGE_URL === "" ? DEFAULT_URL : STORAGE_URL) === "sqlite" ? "sqlite" : "libsql";
let counter = 0;

async function open(): Promise<IWebhookStore> {
  counter += 1;
  const url = ON_SERVER ? STORAGE_URL : `${SCHEME}:${join(dir, `w${counter}.db`).replaceAll("\\", "/")}`;
  const storage = (await openStorage(url, ON_SERVER ? { schema: `t_wh_${process.pid}_${counter}` } : {})) as MikroStorage;
  await storage.createSchema();
  return await storage.webhooks();
}

const sub = (id: string, extra: Partial<WebhookSubscriptionRecord> = {}): WebhookSubscriptionRecord => ({
  id,
  tenant: "t1",
  url: `https://example.com/${id}`,
  eventTypes: ["session.created", "turn.*"],
  secretRef: `secret:db:${id}`,
  enabled: true,
  disabledReason: null,
  firstFailureAt: null,
  createdAt: `2026-01-01T00:00:0${id.length}.000Z`,
  ...extra,
});

const delivery = (n: number, subscriptionId = "a"): WebhookDeliveryRecord => ({
  id: `d${n}`,
  subscriptionId,
  eventSeq: n,
  eventId: `e${n}`,
  attempt: 1,
  status: WebhookDeliveryStatus.Pending,
  statusCode: null,
  durationMs: null,
  error: null,
  nextAttemptAt: null,
  createdAt: `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`,
});

describe("webhook subscriptions", () => {
  test("create, get, list by tenant, update, delete", async () => {
    const store = await open();
    await store.createSubscription(sub("a"));
    await store.createSubscription(sub("bb", { tenant: "t2" }));
    expect(await store.getSubscription("a")).toEqual(sub("a"));
    expect(await store.getSubscription("zz")).toBeNull();
    expect((await store.listSubscriptions()).map((s) => s.id)).toEqual(["a", "bb"]);
    expect((await store.listSubscriptions("t2")).map((s) => s.id)).toEqual(["bb"]);

    expect(await store.updateSubscription("a", { enabled: false, disabledReason: "failing", eventTypes: ["x"], firstFailureAt: "2026-01-02T00:00:00.000Z" })).toBe(true);
    expect(await store.getSubscription("a")).toEqual(sub("a", { enabled: false, disabledReason: "failing", eventTypes: ["x"], firstFailureAt: "2026-01-02T00:00:00.000Z" }));
    expect(await store.updateSubscription("zz", { enabled: false })).toBe(false);

    expect(await store.deleteSubscription("a")).toBe(true);
    expect(await store.deleteSubscription("a")).toBe(false);
    expect(await store.getSubscription("a")).toBeNull();
  });
});

describe("webhook deliveries", () => {
  test("newest first, paged by created_at, updated in place", async () => {
    const store = await open();
    for (let n = 1; n <= 5; n += 1) {
      await store.addDelivery(delivery(n));
    }
    const first = await store.listDeliveries("a", { limit: 2 });
    expect(first.map((d) => d.id)).toEqual(["d5", "d4"]);
    const next = await store.listDeliveries("a", { limit: 10, before: first[1]!.createdAt });
    expect(next.map((d) => d.id)).toEqual(["d3", "d2", "d1"]);

    expect(await store.updateDelivery("d5", { status: WebhookDeliveryStatus.Delivered, statusCode: 200, durationMs: 12, attempt: 2 })).toBe(true);
    expect((await store.listDeliveries("a", { limit: 1 }))[0]).toEqual({ ...delivery(5), status: "delivered", statusCode: 200, durationMs: 12, attempt: 2 });
    expect(await store.updateDelivery("nope", { attempt: 3 })).toBe(false);
  });

  test("trim keeps the newest N of one subscription only", async () => {
    const store = await open();
    for (let n = 1; n <= 4; n += 1) {
      await store.addDelivery(delivery(n));
    }
    await store.addDelivery(delivery(5, "other"));
    expect(await store.trimDeliveries("a", 2)).toBe(2);
    expect(await store.trimDeliveries("a", 2)).toBe(0);
    expect((await store.listDeliveries("a", { limit: 10 })).map((d) => d.id)).toEqual(["d4", "d3"]);
    expect((await store.listDeliveries("other", { limit: 10 })).length).toBe(1);
  });

  test("deleting a subscription deletes its deliveries", async () => {
    const store = await open();
    await store.createSubscription(sub("a"));
    await store.addDelivery(delivery(1));
    await store.addDelivery(delivery(2, "other"));
    await store.deleteSubscription("a");
    expect(await store.listDeliveries("a", { limit: 10 })).toEqual([]);
    expect((await store.listDeliveries("other", { limit: 10 })).length).toBe(1);
  });
});
