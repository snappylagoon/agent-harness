import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import type { INotificationRepository, NotificationRecord } from "@agent-harness/storage/Notifications";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { databaseOf, DEFAULT_URL, openStorage } from "@agent-harness/storage/Storage";
import { ON_SERVER, START } from "../db/support";

const dir = mkdtempSync(join(tmpdir(), "agh-ntf-recipients-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // a temp folder: left for the OS
  }
});

const STORAGE_URL = process.env["STORAGE_URL"] ?? "";
const SCHEME = databaseOf(STORAGE_URL === "" ? DEFAULT_URL : STORAGE_URL) === "sqlite" ? "sqlite" : "libsql";
let opened = 0;

async function open(): Promise<INotificationRepository> {
  opened += 1;
  const url = ON_SERVER ? STORAGE_URL : `${SCHEME}:${join(dir, `r${opened}.db`).replaceAll("\\", "/")}`;
  const storage = (await openStorage(url, { clock: new ManualClock(START), ...(ON_SERVER ? { schema: `t_nr_${process.pid}_${opened}` } : {}) })) as MikroStorage;
  await storage.createSchema();
  return await storage.notifications();
}

const at = (minute: number): Date => new Date(START.getTime() + minute * 60_000);
const row = (id: string, minute: number, subject = id): NotificationRecord => ({
  id,
  kind: "approval_needed",
  sessionId: "s1",
  subject,
  createdAt: at(minute),
  seenAt: null,
  dismissedAt: null,
});
const ids = (rows: readonly NotificationRecord[]): string[] => rows.map((r) => r.id);

describe("notification_recipients", () => {
  test.each([
    { action: "seen", act: (r: INotificationRepository) => r.markSeenFor("ann", ["n1"], at(5)), annUnseen: 0, bobUnseen: 1 },
    { action: "seen, all", act: (r: INotificationRepository) => r.markSeenFor("ann", null, at(5)), annUnseen: 0, bobUnseen: 1 },
    { action: "dismissed", act: (r: INotificationRepository) => r.dismissFor("ann", "n1", at(5)), annUnseen: 0, bobUnseen: 1 },
  ])("$action by one person leaves the other person's row alone", async ({ act, annUnseen, bobUnseen }) => {
    const repository = await open();
    await repository.add(row("n1", 1));
    await repository.addRecipients("n1", ["ann", "bob"]);
    await act(repository);
    expect(await repository.unseenCountFor("ann")).toBe(annUnseen);
    expect(await repository.unseenCountFor("bob")).toBe(bobUnseen);
    expect(ids(await repository.listForPerson("bob", { limit: 10 }))).toEqual(["n1"]);
    expect((await repository.get("n1"))?.seenAt).toBeNull();
  });

  test("a dismiss hides the row from that person only, and the second dismiss changes nothing", async () => {
    const repository = await open();
    await repository.add(row("n1", 1));
    await repository.addRecipients("n1", ["ann", "bob"]);
    expect((await repository.dismissFor("ann", "n1", at(5)))?.dismissedAt).toEqual(at(5));
    expect(await repository.dismissFor("ann", "n1", at(6))).toBeNull();
    expect(await repository.listForPerson("ann", { limit: 10, includeSeen: true })).toEqual([]);
    expect(ids(await repository.listForPerson("bob", { limit: 10, includeSeen: true }))).toEqual(["n1"]);
  });

  test("a person who is no recipient does not see the row", async () => {
    const repository = await open();
    await repository.add(row("n1", 1));
    await repository.addRecipients("n1", ["ann"]);
    expect(await repository.listForPerson("cy", { limit: 10 })).toEqual([]);
    expect(await repository.dismissFor("cy", "n1", at(5))).toBeNull();
    expect(await repository.findUnseenFor("cy", "approval_needed", "n1")).toBeNull();
    expect((await repository.findUnseenFor("ann", "approval_needed", "n1"))?.id).toBe("n1");
  });

  test("addRecipients twice makes one row per person", async () => {
    const repository = await open();
    await repository.add(row("n1", 1));
    await repository.addRecipients("n1", ["ann", "bob", "ann"]);
    await repository.markSeenFor("ann", null, at(5));
    await repository.addRecipients("n1", ["ann", "bob"]);
    expect(await repository.unseenCountFor("ann")).toBe(0);
    expect(await repository.unseenCountFor("bob")).toBe(1);
  });
});

describe("a notification without recipient rows (written before they existed)", () => {
  test("is visible to everyone with its own state", async () => {
    const repository = await open();
    await repository.add({ ...row("old1", 1), seenAt: at(2) });
    await repository.add(row("old2", 3));
    for (const person of ["ann", "bob"]) {
      expect(await repository.unseenCountFor(person)).toBe(1);
      expect(ids(await repository.listForPerson(person, { limit: 10 }))).toEqual(["old2"]);
      expect(ids(await repository.listForPerson(person, { limit: 10, includeSeen: true }))).toEqual(["old2", "old1"]);
    }
  });

  test("a mark seen creates the caller's row and leaves the shared row and the others", async () => {
    const repository = await open();
    await repository.add(row("old", 1));
    expect(ids(await repository.markSeenFor("ann", ["old"], at(5)))).toEqual(["old"]);
    expect(await repository.unseenCountFor("ann")).toBe(0);
    expect(await repository.unseenCountFor("bob")).toBe(1);
    expect((await repository.get("old"))?.seenAt).toBeNull();
    expect(await repository.markSeenFor("ann", ["old"], at(6))).toEqual([]);
  });

  test("a dismiss of an already seen old row keeps its seen time for the caller", async () => {
    const repository = await open();
    await repository.add({ ...row("old", 1), seenAt: at(2) });
    const dismissed = await repository.dismissFor("ann", "old", at(5));
    expect(dismissed?.seenAt).toEqual(at(2));
    expect(dismissed?.dismissedAt).toEqual(at(5));
    expect(ids(await repository.listForPerson("bob", { limit: 10, includeSeen: true }))).toEqual(["old"]);
    expect(await repository.listForPerson("ann", { limit: 10, includeSeen: true })).toEqual([]);
  });
});

describe("notification_preferences", () => {
  test("one person's rows do not change another person's read", async () => {
    const repository = await open();
    await repository.setPreferences("ann", [{ kind: "approval_needed", channel: "os", enabled: false }]);
    await repository.setPreferences("bob", [{ kind: "approval_needed", channel: "os", enabled: true }]);
    expect(await repository.getPreferences("ann")).toEqual([{ personId: "ann", kind: "approval_needed", channel: "os", enabled: false }]);
    expect(await repository.getPreferences("bob")).toEqual([{ personId: "bob", kind: "approval_needed", channel: "os", enabled: true }]);
    expect(await repository.getPreferences("cy")).toEqual([]);
  });

  test("a second write replaces the changed row only", async () => {
    const repository = await open();
    await repository.setPreferences("ann", [
      { kind: "approval_needed", channel: "os", enabled: false },
      { kind: "turn_done", channel: "os", enabled: false },
    ]);
    await repository.setPreferences("ann", [{ kind: "approval_needed", channel: "os", enabled: true }]);
    const rows = await repository.getPreferences("ann");
    expect(rows.map((r) => [r.kind, r.channel, r.enabled])).toEqual([
      ["approval_needed", "os", true],
      ["turn_done", "os", false],
    ]);
  });
});
