import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type IStorage, openStorage } from "@agent-harness/storage/Storage";
import { SessionTurnState, newSession, newSessionJob, newSessionTimeline, newSessionTurn, newSessionType } from "@agent-harness/sessions/records/index";
import type { Session, SessionTurn } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { steps } from "./Steps";
import { World } from "./World";
import { provisionFile } from "./storage/libsql";
import { newBarrier, releaseWhenReady } from "../db/Barrier";

// What is particular to libSQL (features/fake/storage_libsql.feature): in-process contention on a file, two OS processes on one
// file, a rollback after several statements. MikroORM drives libSQL in file mode only (the driver is synchronous).

type Report = { readonly who: string; readonly committed: number; readonly errors: Readonly<Record<string, number>> };

type Held = {
  readonly url: string;
  readonly first: IStorage;
  second: IStorage | null;
  readonly busyMs: number | undefined;
  session: Session | null;
  turns: SessionTurn[];
  race: { readonly reports: Report[]; readonly rows: number; readonly rounds: number } | null;
};

const states = new WeakMap<World, Held>();

function of(world: World): Held {
  const found = states.get(world);
  if (found === undefined) {
    throw new Error("no libSQL store: add 'Given a libSQL file store ...'");
  }
  return found;
}

async function open(world: World, made: { url: string; stop?: () => Promise<void> }, busyMs?: number): Promise<void> {
  const first = await openStorage(made.url, busyMs === undefined ? {} : { busyMs });
  expect(first.database).toBe("libsql");
  await first.createSchema();
  const state: Held = {
    url: made.url,
    first,
    second: null,
    busyMs,
    session: null,
    turns: [],
    race: null,
  };
  states.set(world, state);
  world.asyncCleanups.push(async () => {
    await state.second?.close();
    await first.close();
    await made.stop?.();
  });
}

steps.step("a libSQL file store with a busy timeout of {int} ms", async (world: World, busyMs: number) => {
  await open(world, await provisionFile(), busyMs);
});

steps.step("a libSQL file store", async (world: World) => {
  await open(world, await provisionFile());
});

steps.step("a second libSQL connection to the same store", async (world: World) => {
  const state = of(world);
  state.second = await openStorage(state.url, state.busyMs === undefined ? {} : { busyMs: state.busyMs });
});

function secondOf(state: Held): IStorage {
  if (state.second === null) {
    throw new Error("no second connection: add 'And a second libSQL connection to the same store'");
  }
  return state.second;
}

const yes = (word: string): boolean => word === "yes";

steps.step(
  "its capabilities are rowLocks {string}, skipLocked {string}, concurrentUnits {string}, multiProcess {string}",
  (world: World, rowLocks: string, skipLocked: string, concurrentUnits: string, multiProcess: string) => {
    expect(of(world).first.capabilities).toEqual({
      rowLocks: yes(rowLocks),
      skipLocked: yes(skipLocked),
      concurrentUnits: yes(concurrentUnits),
      multiProcess: yes(multiProcess),
    });
  },
);

// ── seeding ────────────────────────────────────────────────────────────────────────────────────────────────────────────

async function seedSession(uow: ISessionUnitOfWork, turns = 0): Promise<{ session: Session; turns: SessionTurn[] }> {
  if ((await uow.sessionTypes.get("chat")) === null) {
    await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  }
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  const made: SessionTurn[] = [];
  for (let depth = 1; depth <= turns; depth += 1) {
    const turn = newSessionTurn({ sessionId: session.id, originTimelineId: timeline.id, depth, state: SessionTurnState.FinalAnswer });
    await uow.turns.add(turn);
    await uow.timelines.append({ timelineId: timeline.id, turnId: turn.id, depth });
    made.push(turn);
  }
  return { session, turns: made };
}

// ── a rollback after several statements ──────────────────────────────────────────────────────────────────────────────────

steps.step("the first connection writes a session, a timeline, two turns and a job, then rolls back", async (world: World) => {
  const state = of(world);
  const uow = await state.first.unitOfWork();
  const seeded = await seedSession(uow, 2);
  state.session = seeded.session;
  state.turns = seeded.turns;
  const [turn] = seeded.turns;
  await uow.jobs.add(newSessionJob({ sessionId: seeded.session.id, turnId: turn!.id, callId: "c", tool: "t", startedAt: new Date() }));
  await uow.events.mark(turn!.id, 1, "event");
  expect(await uow.sessions.get(seeded.session.id)).not.toBeNull(); // visible inside the unit
  await uow.rollback();
});

async function nothingOf(uow: ISessionUnitOfWork, state: Held): Promise<void> {
  expect(await uow.sessions.get(state.session!.id)).toBeNull();
  expect(await uow.sessionTypes.get("chat")).toBeNull();
  for (const turn of state.turns) {
    expect(await uow.turns.get(turn.id)).toBeNull();
    expect(await uow.events.last(turn.id)).toBe(0);
  }
  expect(await uow.jobs.running()).toEqual([]);
  await uow.commit();
}

steps.step("the second connection finds none of it", async (world: World) => {
  const state = of(world);
  await nothingOf(await secondOf(state).unitOfWork(), state);
});

steps.step("the first connection finds none of it", async (world: World) => {
  const state = of(world);
  await nothingOf(await state.first.unitOfWork(), state);
});

steps.step("the first connection can write and commit afterwards", async (world: World) => {
  const state = of(world);
  const uow = await state.first.unitOfWork();
  const seeded = await seedSession(uow, 1);
  await uow.commit();
  const reader = await secondOf(state).unitOfWork();
  expect(await reader.turns.get(seeded.turns[0]!.id)).not.toBeNull();
  await reader.commit();
});

steps.step("a unit writes a session and a turn, and then fails", async (world: World) => {
  const state = of(world);
  const uow = await state.first.unitOfWork();
  try {
    const seeded = await seedSession(uow, 1);
    state.session = seeded.session;
    throw new Error("the work fails");
  } catch {
    await uow.rollback();
  }
});

steps.step("the store has no session", async (world: World) => {
  const state = of(world);
  const uow = await state.first.unitOfWork();
  expect(await uow.sessions.get(state.session!.id)).toBeNull();
  await uow.commit();
});

// ── two OS processes on one file ───────────────────────────────────────────────────────────────────────────────────────

const WORKER = join(import.meta.dir, "..", "db", "LibsqlWorker.ts");

steps.step("a turn for each of the two workers is committed", async (world: World) => {
  const state = of(world);
  const uow = await state.first.unitOfWork();
  const seeded = await seedSession(uow, 2);
  state.session = seeded.session;
  state.turns = seeded.turns;
  await uow.commit();
});

steps.step("two processes each make {int} read-wait-write transactions on that file in {string} mode", async (world: World, rounds: number, mode: string) => {
  const state = of(world);
  expect(["deferred", "immediate", "default"]).toContain(mode);
  // both workers open the store first and start their rounds together (tests/db/Barrier.ts): the race must overlap
  const dir = mkdtempSync(join(tmpdir(), "libsql-race-"));
  world.cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const barrier = newBarrier(dir);
  const children = [state.turns[0]!, state.turns[1]!].map((turn, index) =>
    Bun.spawn(["bun", WORKER, state.url, mode, String(rounds), index === 0 ? "a" : "b", turn.id], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, BARRIER_DIR: barrier, ...(mode === "deferred" ? { BARRIER_ROUNDS: "2" } : {}) },
    }),
  );
  const finished = children.map(async (child): Promise<Report> => {
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(code, err).toBe(0);
    return JSON.parse(out.trim().split("\n").at(-1)!) as Report;
  });
  await releaseWhenReady(barrier, 2, children);
  const reports = await Promise.all(finished);
  const uow = await state.first.unitOfWork();
  let rows = 0;
  for (const turn of state.turns) {
    rows += await uow.events.last(turn.id);
  }
  await uow.commit();
  state.race = { reports, rows, rounds };
});

steps.step("some libSQL transactions failed", (world: World) => {
  const race = of(world).race!;
  const failed = race.reports.reduce((sum, report) => sum + Object.values(report.errors).reduce((a, b) => a + b, 0), 0);
  expect(failed).toBeGreaterThan(0);
  expect(race.reports.flatMap((report) => Object.keys(report.errors)).every((code) => code.startsWith("SQLITE_BUSY"))).toBe(true);
});

steps.step("no libSQL transaction failed and none was lost", (world: World) => {
  const race = of(world).race!;
  expect(race.reports.map((report) => report.errors)).toEqual([{}, {}]);
  expect(race.reports.map((report) => report.committed)).toEqual([race.rounds, race.rounds]);
  expect(race.rows).toBe(2 * race.rounds);
});
