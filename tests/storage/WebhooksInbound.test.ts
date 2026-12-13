import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";

import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { databaseOf, DEFAULT_URL, openStorage } from "@agent-harness/storage/Storage";
import type { InboundHookRecord, IWebhookStore } from "@agent-harness/storage/Webhooks";
import { ON_SERVER } from "../db/support";

const dir = mkdtempSync(join(tmpdir(), "agh-webhooks-in-"));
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
  const url = ON_SERVER ? STORAGE_URL : `${SCHEME}:${join(dir, `i${counter}.db`).replaceAll("\\", "/")}`;
  const storage = (await openStorage(url, ON_SERVER ? { schema: `t_whi_${process.pid}_${counter}` } : {})) as MikroStorage;
  await storage.createSchema();
  return await storage.webhooks();
}

const hook = (name: string, extra: Partial<InboundHookRecord> = {}): InboundHookRecord => ({
  name,
  secretRef: `secret:db:webhook-in-${name}`,
  eventType: `external.${name}.received`,
  enabled: true,
  createdAt: `2026-01-01T00:00:0${name.length}.000Z`,
  ...extra,
});

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-01T01:00:00.000Z";
const T2 = "2026-01-01T02:00:00.000Z";

describe("inbound hooks", () => {
  test("create, get, list oldest first, update, delete", async () => {
    const store = await open();
    await store.createInboundHook(hook("bb"));
    await store.createInboundHook(hook("a"));
    expect(await store.getInboundHook("a")).toEqual(hook("a"));
    expect(await store.getInboundHook("zz")).toBeNull();
    expect((await store.listInboundHooks()).map((h) => h.name)).toEqual(["a", "bb"]);
    expect(await store.updateInboundHook("a", { enabled: false })).toBe(true);
    expect((await store.getInboundHook("a"))?.enabled).toBe(false);
    expect(await store.updateInboundHook("zz", { enabled: false })).toBe(false);
    expect(await store.deleteInboundHook("a")).toBe(true);
    expect(await store.deleteInboundHook("a")).toBe(false);
  });
});

describe("seen webhook ids", () => {
  test("markSeen is true once per (hook, id) while unexpired, and expiry frees the id", async () => {
    const store = await open();
    expect(await store.markSeen("h", "m1", T1, T0)).toBe(true);
    expect(await store.markSeen("h", "m1", T1, T0)).toBe(false);
    expect(await store.markSeen("other", "m1", T1, T0)).toBe(true);
    expect(await store.markSeen("h", "m1", T2, T1)).toBe(true);
    expect(await store.markSeen("h", "m1", T2, T1)).toBe(false);
  });

  test("concurrent markSeen of one id has exactly one winner", async () => {
    const store = await open();
    const wins = await Promise.all(Array.from({ length: 5 }, () => store.markSeen("h", "race", T1, T0)));
    expect(wins.filter(Boolean)).toHaveLength(1);
  });

  test("purgeSeen removes the expired ones; deleting a hook removes its ids", async () => {
    const store = await open();
    await store.createInboundHook(hook("h"));
    await store.markSeen("h", "old", T1, T0);
    await store.markSeen("h", "new", T2, T0);
    expect(await store.purgeSeen(T1)).toBe(1);
    expect(await store.markSeen("h", "new", T2, T0)).toBe(false);
    await store.deleteInboundHook("h");
    expect(await store.markSeen("h", "new", T2, T0)).toBe(true);
  });
});
