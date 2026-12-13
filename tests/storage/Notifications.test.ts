import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import type { INotificationRepository, NotificationRecord } from "@agent-harness/storage/Notifications";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { databaseOf, DEFAULT_URL, openStorage } from "@agent-harness/storage/Storage";
import { ON_SERVER, START } from "../db/support";

const dir = mkdtempSync(join(tmpdir(), "agh-notifications-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // a temp folder: left for the OS
  }
});

const STORAGE_URL = process.env["STORAGE_URL"] ?? "";
const SCHEME = databaseOf(STORAGE_URL === "" ? DEFAULT_URL : STORAGE_URL) === "sqlite" ? "sqlite" : "libsql";

async function open(): Promise<INotificationRepository> {
  const url = ON_SERVER ? STORAGE_URL : `${SCHEME}:${join(dir, "n.db").replaceAll("\\", "/")}`;
  const storage = (await openStorage(url, { clock: new ManualClock(START), ...(ON_SERVER ? { schema: `t_nt_${process.pid}` } : {}) })) as MikroStorage;
  await storage.createSchema();
  return await storage.notifications();
}

const row = (id: string, minute: number, subject = id): NotificationRecord => ({
  id,
  kind: "approval_needed",
  sessionId: "s1",
  subject,
  createdAt: new Date(START.getTime() + minute * 60_000),
  seenAt: null,
  dismissedAt: null,
});

describe("the notifications table", () => {
  test("add once, find unseen, list newest first, mark seen, dismiss", async () => {
    const repository = await open();
    expect(await repository.add(row("n1", 1, "a1"))).toBe(true);
    expect(await repository.add(row("n1", 1, "a1"))).toBe(false);
    await repository.add(row("n2", 2, "a2"));
    expect((await repository.findUnseen("approval_needed", "a1"))?.id).toBe("n1");
    expect((await repository.list({ limit: 10 })).map((r) => r.id)).toEqual(["n2", "n1"]);
    expect(await repository.unseenCount()).toBe(2);

    const at = new Date(START.getTime() + 3 * 60_000);
    expect((await repository.markSeen(["n1"], at)).map((r) => r.id)).toEqual(["n1"]);
    expect(await repository.markSeen(["n1"], at)).toEqual([]);
    expect(await repository.findUnseen("approval_needed", "a1")).toBeNull();
    expect((await repository.get("n1"))?.seenAt).toEqual(at);
    expect((await repository.list({ limit: 10, includeSeen: true })).map((r) => r.id)).toEqual(["n2", "n1"]);

    expect((await repository.dismiss("n2", at))?.dismissedAt).toEqual(at);
    expect(await repository.dismiss("n2", at)).toBeNull();
    expect(await repository.unseenCount()).toBe(0);
    expect((await repository.list({ limit: 10, includeSeen: true })).map((r) => r.id)).toEqual(["n1"]);
  });
});
