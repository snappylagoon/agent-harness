import { afterAll, describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";
import { newSessionFolder } from "@agent-harness/sessions";
import { seedSession } from "../db/support";
import { openTestStore } from "../event-bus/StoreSupport";

const store = await openTestStore();
afterAll(async () => await store.close());

const NOW = new Date("2026-12-18T10:00:00Z");
const row = (sessionId: string, path: string, access = "read") => newSessionFolder({ sessionId, path, access });

/** A committed session; `work` runs in a second unit that is committed (or rolled back) after it. */
async function world() {
  const first = await store.storage.unitOfWork();
  const { session } = await seedSession(first);
  await first.commit();
  const other = await store.storage.unitOfWork();
  const { session: stranger } = await seedSession(other);
  await other.commit();
  const eventsAfter = async (seq: number) => {
    const u = await store.storage.unitOfWork();
    try { return (await (u as any).eventLog.read(seq, 100)).filter((e: { type: string }) => e.type === EventType.SessionFoldersChanged); } finally { await u.commit(); }
  };
  const head = async () => {
    const u = await store.storage.unitOfWork();
    try { return (await (u as any).eventLog.head()) as number; } finally { await u.commit(); }
  };
  return { id: session.id, other: stranger.id, eventsAfter, head: await head() };
}
const inUnit = async <T>(work: (u: Awaited<ReturnType<typeof store.storage.unitOfWork>>) => Promise<T>, commit = true): Promise<T> => {
  const u = await store.storage.unitOfWork();
  try { return await work(u); } finally { await (commit ? u.commit() : u.rollback()); }
};

describe("the effect of each change on the chat's own rows", () => {
  test.each([
    { name: "add", run: (u: any, id: string) => u.sessionFolders.add(row(id, "/a/B", "ask")), paths: ["/a/B"], access: "ask" },
    { name: "add the same path in another case replaces the row", run: async (u: any, id: string) => { await u.sessionFolders.add(row(id, "/a/b", "read")); await u.sessionFolders.add(row(id, "/A/B", "full")); }, paths: ["/a/b"], access: "full" },
    { name: "set access", run: async (u: any, id: string) => { await u.sessionFolders.add(row(id, "/a/b")); await u.sessionFolders.setAccess(id, "/A/B", "write"); }, paths: ["/a/b"], access: "write" },
    { name: "remove", run: async (u: any, id: string) => { await u.sessionFolders.add(row(id, "/a/b")); expect(await u.sessionFolders.remove(id, "/A/B")).toBe(1); }, paths: [], access: undefined },
  ])("$name", async ({ run, paths, access }) => {
    const w = await world();
    await inUnit(async (u) => {
      await run(u, w.id);
      await u.sessionFolders.add(row(w.other, "/untouched"));
    });
    const mine = await inUnit(async (u) => await u.sessionFolders.list(w.id));
    expect(mine.map((r) => r.path)).toEqual(paths);
    expect(mine[0]?.access).toBe(access);
    expect((await inUnit(async (u) => await u.sessionFolders.list(w.other))).map((r) => r.path)).toEqual(["/untouched"]);
  });

  test("removing a path that is not there changes nothing and emits nothing", async () => {
    const w = await world();
    expect(await inUnit(async (u) => await u.sessionFolders.remove(w.id, "/nope"))).toBe(0);
    expect(await w.eventsAfter(w.head)).toEqual([]);
  });

  test("set_project_folders creates the prefs row, then updates it", async () => {
    const w = await world();
    expect(await inUnit(async (u) => await u.sessionFolders.prefs(w.id))).toBeNull();
    await inUnit(async (u) => await u.sessionFolders.setProjectFolders(w.id, true));
    expect((await inUnit(async (u) => await u.sessionFolders.prefs(w.id)))?.projectFoldersEnabled).toBe(true);
    await inUnit(async (u) => await u.sessionFolders.setProjectFolders(w.id, false));
    expect((await inUnit(async (u) => await u.sessionFolders.prefs(w.id)))?.projectFoldersEnabled).toBe(false);
  });
});

describe("the seed", () => {
  test("two seeds make one copy and set seeded_at once", async () => {
    const w = await world();
    const library = [row("-", "/lib/One"), row("-", "/lib/two", "full")];
    expect(await inUnit(async (u) => await u.sessionFolders.seedOnce(w.id, library, NOW))).toBe(true);
    expect(await inUnit(async (u) => await u.sessionFolders.seedOnce(w.id, library, new Date(NOW.getTime() + 1000)))).toBe(false);
    const rows = await inUnit(async (u) => await u.sessionFolders.list(w.id));
    expect(rows.map((r) => [r.sessionId, r.path, r.access])).toEqual([[w.id, "/lib/One", "read"], [w.id, "/lib/two", "full"]]);
    expect((await inUnit(async (u) => await u.sessionFolders.prefs(w.id)))?.seededAt).toEqual(NOW);
    expect(await w.eventsAfter(w.head)).toHaveLength(1);
  });

  test("a path the chat already has (any case) is kept, not copied over", async () => {
    const w = await world();
    await inUnit(async (u) => await u.sessionFolders.add(row(w.id, "/lib/ONE", "ask")));
    await inUnit(async (u) => await u.sessionFolders.seedOnce(w.id, [row("-", "/lib/one", "full")], NOW));
    expect((await inUnit(async (u) => await u.sessionFolders.list(w.id))).map((r) => [r.path, r.access])).toEqual([["/lib/ONE", "ask"]]);
  });

  test("a seed after set_project_folders still copies once", async () => {
    const w = await world();
    await inUnit(async (u) => await u.sessionFolders.setProjectFolders(w.id, true));
    expect(await inUnit(async (u) => await u.sessionFolders.seedOnce(w.id, [row("-", "/x")], NOW))).toBe(true);
    expect((await inUnit(async (u) => await u.sessionFolders.prefs(w.id)))?.projectFoldersEnabled).toBe(true);
  });
});

describe("events and the session delete", () => {
  test("a change appends session.folders_changed on commit, with the session id, and a rollback appends nothing", async () => {
    const w = await world();
    await inUnit(async (u) => await u.sessionFolders.add(row(w.id, "/gone")), false);
    expect(await w.eventsAfter(w.head)).toEqual([]);
    await inUnit(async (u) => await u.sessionFolders.add(row(w.id, "/kept")));
    const events = await w.eventsAfter(w.head);
    expect(events.map((e: { subject: string; data: { session_id: string } }) => [e.subject, e.data.session_id])).toEqual([[w.id, w.id]]);
  });

  test("deleting the session removes its rows of both tables and no other session's", async () => {
    const w = await world();
    await inUnit(async (u) => {
      await u.sessionFolders.add(row(w.id, "/a"));
      await u.sessionFolders.setProjectFolders(w.id, true);
      await u.sessionFolders.add(row(w.other, "/b"));
      await u.sessionFolders.setProjectFolders(w.other, true);
    });
    await inUnit(async (u) => void (await u.sessions.delete(w.id)));
    expect(await inUnit(async (u) => await u.sessionFolders.list(w.id))).toEqual([]);
    expect(await inUnit(async (u) => await u.sessionFolders.prefs(w.id))).toBeNull();
    expect(await inUnit(async (u) => await u.sessionFolders.list(w.other))).toHaveLength(1);
    expect(await inUnit(async (u) => await u.sessionFolders.prefs(w.other))).not.toBeNull();
  });
});
