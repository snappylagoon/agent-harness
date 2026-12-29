import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManualClock } from "@agent-harness/core/Clock";
import { newSession, newSessionTimeline, newSessionType, newSessionTurn, type HarnessSessionKey, type ISessionUnitOfWork } from "@agent-harness/sessions";
import { openStorage, type IStorage } from "../src/Storage";
import type { MikroStorage } from "../src/orm/mikro/Storage";
import { HarnessSessionEntity, SessionTimelineEntity } from "../src/orm/mikro/Entities";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    for (let attempt = 0; ; attempt += 1) {
      Bun.gc(true);
      try {
        rmSync(directory, { recursive: true, force: true });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 5) throw error;
        await Bun.sleep(25);
      }
    }
  }
});

async function seedHarnessSession(uow: ISessionUnitOfWork, tenant: string) {
  if (await uow.sessionTypes.get("chat") === null) await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann", tenant });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  return { session, timeline };
}


const identity = { nativeSessionId: "thread-1", cwd: "C:/project" };

for (const driver of ["libsql", "sqlite"]) describe(`${driver} harness sessions`, () => {
  let storage: IStorage;
  let uow: ISessionUnitOfWork;
  let key: HarnessSessionKey;
  let clock: ManualClock;
  let url: string;

  const scenario = async (work: () => Promise<void>): Promise<void> => {
    const directory = mkdtempSync(join(tmpdir(), "harness-sessions-"));
    temporaryDirectories.push(directory);
    const file = join(directory, "test.db");
    url = `${driver}:${file.replaceAll("\\", "/")}`;
    clock = new ManualClock(new Date("2026-12-29T12:00:00Z"));
    storage = await openStorage(url, { clock });
    try {
      await storage.createSchema();
      uow = await storage.unitOfWork();
      const { session, timeline } = await seedHarnessSession(uow, "tenant-a");
      key = { tenant: session.tenant, sessionId: session.id, timelineId: timeline.id, harnessId: "codex" };
      await uow.commit();
      await work();
    } finally {
      await uow?.rollback();
      await storage.close();
    }
  };

  test("association and timestamps survive reopening; arbitrary state paths are not stored", async () => scenario(async () => {
    const saved = await uow.harnessSessions.upsert(key, { ...identity, stateDir: "private/path" } as typeof identity);
    expect(saved).toEqual({ ...key, ...identity, coveredThroughMessageId: null, createdAt: clock.now(), updatedAt: clock.now() });
    await uow.commit();
    await storage.close();
    storage = await openStorage(url, { clock });
    await storage.createSchema();
    uow = await storage.unitOfWork();
    expect(await uow.harnessSessions.find(key)).toEqual(saved);
    expect(Object.keys(HarnessSessionEntity.meta.properties)).not.toContain("stateDir");
  }));

  test("every key component isolates reads and coverage writes, including a branch with copied history", async () => scenario(async () => {
    await uow.harnessSessions.upsert(key, identity);
    const sourceTurn = newSessionTurn({ sessionId: key.sessionId, originTimelineId: key.timelineId, depth: 0 });
    await uow.turns.add(sourceTurn);
    await uow.timelines.append({ timelineId: key.timelineId, turnId: sourceTurn.id, depth: 0 });
    const branch = newSessionTimeline({ sessionId: key.sessionId, parentTimelineId: key.timelineId });
    await uow.timelines.add(branch);
    await uow.timelines.copyMembership(key.timelineId, branch.id, { throughDepth: 0 });
    const other = await seedHarnessSession(uow, "tenant-b");
    for (const patch of [
      { tenant: "tenant-b" }, { sessionId: other.session.id }, { timelineId: branch.id }, { harnessId: "claude-code" },
    ]) {
      const target = { ...key, ...patch };
      expect(await uow.harnessSessions.find(target)).toBeNull();
      expect(await uow.harnessSessions.updateCoverage(target, { ...identity, coveredThroughMessageId: null }, "m1")).toBe(false);
    }
    const branchKey = { ...key, timelineId: branch.id };
    await uow.harnessSessions.upsert(branchKey, { ...identity, nativeSessionId: "branch-thread" });
    expect((await uow.harnessSessions.find(key))?.nativeSessionId).toBe(identity.nativeSessionId);
    expect((await uow.harnessSessions.find(branchKey))?.coveredThroughMessageId).toBeNull();
  }));

  test.each(["tenant", "session", "timeline"])("upsert rejects mismatched %s ownership", async (part) => scenario(async () => {
    const other = await seedHarnessSession(uow, "tenant-b");
    const invalid = { ...key, ...(part === "tenant" ? { tenant: "tenant-b" } : part === "session" ? { sessionId: other.session.id } : { timelineId: other.timeline.id }) };
    await expect(uow.harnessSessions.upsert(invalid, identity)).rejects.toThrow("does not belong");
    expect(await uow.harnessSessions.find(invalid)).toBeNull();
  }));

  test("coverage compares identity and the previous marker and can be rolled back", async () => scenario(async () => {
    const saved = await uow.harnessSessions.upsert(key, identity);
    await uow.commit();
    clock.advance(10);
    const expected = { ...identity, coveredThroughMessageId: null };
    expect(await uow.harnessSessions.updateCoverage(key, expected, "m1")).toBe(true);
    expect(await uow.harnessSessions.updateCoverage(key, expected, "stale")).toBe(false);
    expect(await uow.harnessSessions.updateCoverage(key, { ...expected, nativeSessionId: "old-thread", coveredThroughMessageId: "m1" }, "stale")).toBe(false);
    expect(await uow.harnessSessions.updateCoverage(key, { ...expected, cwd: "other", coveredThroughMessageId: "m1" }, "stale")).toBe(false);
    expect(await uow.harnessSessions.find(key)).toEqual({ ...saved, coveredThroughMessageId: "m1", updatedAt: clock.now() });
    await uow.rollback();
    expect(await uow.harnessSessions.find(key)).toEqual(saved);
  }));

  test.each(["nativeSessionId", "cwd"] as const)("replacing %s clears coverage and preserves creation time", async (field) => scenario(async () => {
    const first = await uow.harnessSessions.upsert(key, identity);
    await uow.harnessSessions.updateCoverage(key, { ...identity, coveredThroughMessageId: null }, "m1");
    await uow.commit();
    clock.advance(10);
    const unchanged = await uow.harnessSessions.upsert(key, identity);
    expect(unchanged.coveredThroughMessageId).toBe("m1");
    expect(unchanged.updatedAt).toEqual(first.updatedAt);
    const replaced = await uow.harnessSessions.upsert(key, { ...identity, [field]: "replacement" });
    expect(replaced.coveredThroughMessageId).toBeNull();
    expect(replaced.createdAt).toEqual(first.createdAt);
    expect(replaced.updatedAt).toEqual(clock.now());
    expect(await uow.harnessSessions.updateCoverage(key, { ...identity, coveredThroughMessageId: "m1" }, "stale")).toBe(false);
    await uow.commit();
    expect(await uow.harnessSessions.find(key)).toEqual(replaced);
  }));

  test("session deletion removes all its associations and preserves another session", async () => scenario(async () => {
    const other = await seedHarnessSession(uow, key.tenant);
    const otherKey = { ...key, tenant: other.session.tenant, sessionId: other.session.id, timelineId: other.timeline.id };
    await uow.harnessSessions.upsert(key, identity);
    await uow.harnessSessions.upsert({ ...key, harnessId: "pi" }, identity);
    await uow.harnessSessions.upsert(otherKey, identity);
    await uow.sessions.delete(key.sessionId);
    await uow.commit();
    expect(await uow.harnessSessions.find(key)).toBeNull();
    expect(await uow.harnessSessions.find({ ...key, harnessId: "pi" })).toBeNull();
    expect(await uow.harnessSessions.find(otherKey)).not.toBeNull();
  }));

  test("deleting a timeline cascades its association without touching a sibling", async () => scenario(async () => {
    const branch = newSessionTimeline({ sessionId: key.sessionId, parentTimelineId: key.timelineId });
    await uow.timelines.add(branch);
    const branchKey = { ...key, timelineId: branch.id };
    await uow.harnessSessions.upsert(key, identity);
    await uow.harnessSessions.upsert(branchKey, identity);
    await uow.commit();
    const mikro = (storage as MikroStorage).mikro;
    await mikro.em.fork().nativeDelete(SessionTimelineEntity, { id: branch.id });
    expect(await uow.harnessSessions.find(branchKey)).toBeNull();
    expect(await uow.harnessSessions.find(key)).not.toBeNull();
  }));

  test("schema creation adds the table to an existing database", async () => scenario(async () => {
    const mikro = (storage as MikroStorage).mikro;
    await mikro.em.getConnection().execute("drop table harness_sessions");
    await storage.createSchema();
    await uow.harnessSessions.upsert(key, identity);
    await uow.commit();
    expect((await uow.harnessSessions.find(key))?.nativeSessionId).toBe(identity.nativeSessionId);
  }));
});
