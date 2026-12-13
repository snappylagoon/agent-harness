import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ManualClock } from "@agent-harness/core/Clock";
import { ONE_OPEN_TURN_INDEX } from "@agent-harness/storage/orm/mikro/Indexes";
import { DEFAULT_URL, databaseOf, openStorage } from "@agent-harness/storage/Storage";
import { SessionTurnState, newSession, newSessionTimeline, newSessionTurn, newSessionType } from "@agent-harness/sessions/records/index";
import { ON_SERVER, START } from "../db/support";

// The partial unique index is made by `createSchema` on every store, new or old. These run on libSQL (default) and SQLite
// (`STORAGE_URL=sqlite:`); PostgreSQL has its own schema step and is not covered here.
const database = databaseOf((process.env["STORAGE_URL"] ?? "") === "" ? DEFAULT_URL : (process.env["STORAGE_URL"] as string));
const scheme = database === "sqlite" ? "sqlite" : "libsql";
const maybe = ON_SERVER ? test.skip : test;

async function opened(path: string, warnings: string[]) {
  const storage = await openStorage(`${scheme}:${path.replaceAll("\\", "/")}`, { clock: new ManualClock(START), poolSize: 2, warn: (message) => warnings.push(message) });
  await storage.createSchema();
  return storage;
}

async function indexes(storage: Awaited<ReturnType<typeof opened>>): Promise<string[]> {
  const mikro = (storage as unknown as { mikro: { em: { getConnection(): { execute(sql: string): Promise<{ name: string }[]> } } } }).mikro;
  return (await mikro.em.getConnection().execute("select name from sqlite_master where type = 'index'")).map((row) => row.name);
}

async function raw(storage: Awaited<ReturnType<typeof opened>>, sql: string): Promise<void> {
  const mikro = (storage as unknown as { mikro: { em: { getConnection(): { execute(sql: string): Promise<unknown> } } } }).mikro;
  await mikro.em.getConnection().execute(sql);
}

/** A session with its timeline, and a way to add turns of it in a state. */
async function sessionOf(storage: Awaited<ReturnType<typeof opened>>) {
  const uow = await storage.unitOfWork();
  await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  await uow.commit();
  let depth = 0;
  const add = async (state: SessionTurnState): Promise<void> => {
    await uow.turns.add(newSessionTurn({ sessionId: session.id, originTimelineId: timeline.id, depth: (depth += 1), state }));
    await uow.commit();
  };
  return { uow, add };
}

describe("one open turn per session", () => {
  maybe("a new store has the index, and the database refuses a second open turn but not any number of ended ones", async () => {
    const warnings: string[] = [];
    const storage = await opened(join(mkdtempSync(join(tmpdir(), "w2-idx-")), "a.db"), warnings);
    expect(await indexes(storage)).toContain(ONE_OPEN_TURN_INDEX);
    const { uow, add } = await sessionOf(storage);
    await add(SessionTurnState.FinalAnswer);
    await add(SessionTurnState.Failed);
    await add(SessionTurnState.Pending);
    await expect(add(SessionTurnState.Running)).rejects.toThrow();
    await uow.rollback();
    expect(warnings).toEqual([]);
    await storage.close();
  });

  maybe("a store made before the index gets it on start; one that breaks the rule is told, kept as it is, and indexed once repaired", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "w2-idx-")), "b.db");
    const warnings: string[] = [];
    const old = await opened(path, warnings);
    // an old store: no index, and two open turns of one session
    await raw(old, `drop index "${ONE_OPEN_TURN_INDEX}"`);
    const { uow, add } = await sessionOf(old);
    await add(SessionTurnState.Running);
    await add(SessionTurnState.AwaitingInput);
    await uow.commit();
    await old.close();

    const again: string[] = [];
    const skipped = await opened(path, again);
    expect(await indexes(skipped)).not.toContain(ONE_OPEN_TURN_INDEX);
    expect(again).toHaveLength(1);
    expect(again[0]).toContain(ONE_OPEN_TURN_INDEX);
    // it opens and reads as before
    const reading = await skipped.unitOfWork();
    expect(await reading.sessions.countOfType("chat")).toBe(1);
    await reading.commit();
    await raw(skipped, `update session_turns set state = 'failed' where state = 'awaiting_input'`);
    await skipped.close();

    const repaired: string[] = [];
    const fixed = await opened(path, repaired);
    expect(repaired).toEqual([]);
    expect(await indexes(fixed)).toContain(ONE_OPEN_TURN_INDEX);
    // idempotent: a third start changes nothing and says nothing
    await fixed.createSchema();
    expect(repaired).toEqual([]);
    await fixed.close();
  });
});
