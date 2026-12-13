import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFERRED, type IStorage, type StorageOptions, openStorage } from "@agent-harness/storage/Storage";
import { newSessionType } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { steps } from "./Steps";
import { World } from "./World";

// features/fake/storage_file_defaults.feature: what a file store does by default when connections contend, on libSQL and SQLite.
// The store is opened twice in one process on purpose: the drivers are synchronous, which is what a blocking wait would stall.

type Contenders = {
  readonly url: string;
  readonly options: StorageOptions;
  readonly first: IStorage;
  second: IStorage | null;
  attempt: { readonly error: unknown; readonly ms: number } | null;
  holding: ISessionUnitOfWork | null;
  maxGap: number;
  lastTick: number;
  timer: ReturnType<typeof setInterval> | null;
  race: { readonly attempted: number; readonly committed: string[]; readonly failed: string[] } | null;
};

const states = new WeakMap<World, Contenders>();

function of(world: World): Contenders {
  const found = states.get(world);
  if (found === undefined) {
    throw new Error("no file store: add 'Given a \"libsql\" file store opened with ...'");
  }
  return found;
}

async function open(world: World, database: string, options: StorageOptions): Promise<void> {
  expect(["libsql", "sqlite"]).toContain(database);
  const dir = mkdtempSync(join(tmpdir(), "file-defaults-"));
  const url = `${database}:${join(dir, "store.db").replaceAll("\\", "/")}`;
  const first = await openStorage(url, options);
  await first.createSchema();
  const state: Contenders = { url, options, first, second: null, attempt: null, holding: null, maxGap: 0, lastTick: 0, timer: null, race: null };
  states.set(world, state);
  world.asyncCleanups.push(async () => {
    if (state.timer !== null) {
      clearInterval(state.timer);
    }
    await state.holding?.rollback().catch(() => undefined);
    await state.second?.close();
    await first.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
}

steps.step("a {string} file store opened with busyMs {int}", async (world: World, database: string, busyMs: number) => {
  await open(world, database, { busyMs });
});

steps.step("a {string} file store opened with the default options", async (world: World, database: string) => {
  await open(world, database, {});
});

steps.step("a {string} file store opened with the deferred options", async (world: World, database: string) => {
  await open(world, database, DEFERRED);
});

steps.step("a second connection to the same file store", async (world: World) => {
  const state = of(world);
  state.second = await openStorage(state.url, state.options);
});

function secondOf(state: Contenders): IStorage {
  if (state.second === null) {
    throw new Error("no second connection: add 'And a second connection to the same file store'");
  }
  return state.second;
}

/** Watch the event loop: the longest a 10 ms timer was late, from now on. */
function watchLoop(state: Contenders): void {
  state.maxGap = 0;
  state.lastTick = performance.now();
  if (state.timer !== null) {
    clearInterval(state.timer);
  }
  state.timer = setInterval(() => {
    const now = performance.now();
    state.maxGap = Math.max(state.maxGap, now - state.lastTick - 10);
    state.lastTick = now;
  }, 10);
}

/** The longest the loop was held, counting a block that has only just ended and has not ticked yet. */
function gapOf(state: Contenders): number {
  return Math.max(state.maxGap, performance.now() - state.lastTick - 10);
}

function codeOf(error: unknown): string {
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    const code = (cause as { code?: string }).code;
    if (code !== undefined) {
      return code;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

steps.step("the first connection holds an uncommitted write", async (world: World) => {
  const state = of(world);
  state.holding = await state.first.unitOfWork();
  await state.holding.sessionTypes.add(newSessionType({ code: "held", name: "held" }));
});

async function secondWrites(state: Contenders): Promise<void> {
  const second = await secondOf(state).unitOfWork();
  watchLoop(state);
  const began = performance.now();
  let error: unknown = null;
  try {
    await second.sessionTypes.add(newSessionType({ code: "other", name: "other" }));
    await second.commit();
  } catch (caught) {
    error = caught;
    await second.rollback().catch(() => undefined);
  }
  state.attempt = { error, ms: performance.now() - began };
}

steps.step("the second connection tries to write a row", async (world: World) => {
  await secondWrites(of(world));
});

steps.step("the second connection tries to write a row while the first commits after {int} ms", async (world: World, ms: number) => {
  const state = of(world);
  const holder = state.holding!;
  const commit = Bun.sleep(ms).then(async () => {
    await holder.commit();
    state.holding = null;
  });
  await Promise.all([secondWrites(state), commit]);
});

steps.step("the second connection reads the row while the first commits after {int} ms", async (world: World, ms: number) => {
  const state = of(world);
  const holder = state.holding!;
  const reader = await secondOf(state).unitOfWork();
  const commit = Bun.sleep(ms).then(async () => {
    await holder.commit();
    state.holding = null;
  });
  const began = performance.now();
  const read = (async () => {
    const found = await reader.sessionTypes.get("held");
    await reader.commit();
    state.attempt = { error: found === null ? new Error("the row was not there") : null, ms: performance.now() - began };
  })();
  await Promise.all([read, commit]);
});

steps.step("the second connection read the committed row after at least {int} ms", (world: World, ms: number) => {
  const attempt = of(world).attempt!;
  expect(attempt.error).toBeNull();
  expect(attempt.ms).toBeGreaterThanOrEqual(ms);
});

steps.step("the second connection's write failed with the code {string}", (world: World, code: string) => {
  const attempt = of(world).attempt;
  expect(attempt?.error).not.toBeNull();
  expect(codeOf(attempt!.error)).toBe(code);
});

steps.step("the second connection's write succeeded after at least {int} ms", (world: World, ms: number) => {
  const attempt = of(world).attempt!;
  expect(attempt.error).toBeNull();
  expect(attempt.ms).toBeGreaterThanOrEqual(ms);
});

steps.step("the second connection gave up after at least {int} ms", (world: World, ms: number) => {
  expect(of(world).attempt!.ms).toBeGreaterThanOrEqual(ms);
});

steps.step("the event loop was never blocked for more than {int} ms meanwhile", (world: World, ms: number) => {
  expect(gapOf(of(world))).toBeLessThan(ms);
});

steps.step("both writes are stored", async (world: World) => {
  const state = of(world);
  const uow = await state.first.unitOfWork();
  expect(await uow.sessionTypes.get("held")).not.toBeNull();
  expect(await uow.sessionTypes.get("other")).not.toBeNull();
  await uow.commit();
});

steps.step("{int} concurrent tasks on each connection make {int} read-wait-write transactions", async (world: World, tasks: number, rounds: number) => {
  const state = of(world);
  watchLoop(state);
  const committed: string[] = [];
  const failed: string[] = [];
  const stores = [state.first, secondOf(state)];
  await Promise.all(
    stores.flatMap((storage, s) =>
      Array.from({ length: tasks }, async (_, t) => {
        const uow = await storage.unitOfWork();
        for (let round = 0; round < rounds; round += 1) {
          const code = `c${s}-t${t}-r${round}`;
          try {
            await uow.sessionTypes.get("read-first");
            await Bun.sleep(Math.random() * 4);
            await uow.sessionTypes.add(newSessionType({ code, name: code }));
            await uow.commit();
            committed.push(code);
          } catch (error) {
            await uow.rollback().catch(() => undefined);
            failed.push(codeOf(error));
          }
        }
      }),
    ),
  );
  state.race = { attempted: stores.length * tasks * rounds, committed, failed };
});

steps.step("every transaction committed and all of them are stored", async (world: World) => {
  const state = of(world);
  const race = state.race!;
  expect(race.failed).toEqual([]);
  expect(race.committed.length).toBe(race.attempted);
  const uow = await state.first.unitOfWork();
  let stored = 0;
  for (const code of race.committed) {
    stored += (await uow.sessionTypes.get(code)) === null ? 0 : 1;
  }
  await uow.commit();
  expect(stored).toBe(race.attempted);
});

steps.step("some transactions failed with SQLITE_BUSY", (world: World) => {
  const race = of(world).race!;
  expect(race.failed.length).toBeGreaterThan(0);
  expect(race.failed.every((code) => code.startsWith("SQLITE_BUSY"))).toBe(true);
});
