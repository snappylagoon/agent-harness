import { expect } from "bun:test";

import { SQL } from "bun";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { type IStorage, openStorage } from "@agent-harness/storage/Storage";
import { SessionTurnState, newSession, newSessionTimeline, newSessionTurn, newSessionType, sessionMessageOf } from "@agent-harness/sessions/records/index";
import type { Session, SessionTurn } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { provision, warmUp } from "./storage/postgres";
import { steps } from "./Steps";
import { World } from "./World";

// The PostgreSQL-only scenarios (features/fake/storage_postgres.feature): what a real server gives that the shared conformance
// scenarios (StorageSteps.ts) cannot ask of SQLite. The server is provisioned by tests/bdd/storage/postgres.ts.

warmUp();

type Pg = {
  url: string;
  storage: IStorage;
  /** The units the scenario's steps open, in order: the first and the second of the scenario are `units[0]` and `units[1]`. */
  units: ISessionUnitOfWork[];
  others: ISessionUnitOfWork[];
  session: Session | null;
  turns: SessionTurn[];
  claims: (SessionTurn | null)[];
  claimed: string[];
  waiting: { done: boolean; startedAt: number; promise: Promise<number> } | null;
  firstCommittedAt: number;
  finishedAt: number;
  /** The stores of the scenario that has several, by schema name. */
  schemas: Map<string, IStorage>;
};

const state = new WeakMap<World, Pg>();

function pgOf(world: World): Pg {
  const found = state.get(world);
  if (found === undefined) {
    throw new Error("no PostgreSQL store: add 'Given a PostgreSQL store ...'");
  }
  return found;
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
};

/** A bounded wait: a unit blocked by another must fail the scenario, not hang it. */
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: still waiting after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function open(world: World, schema?: string): Promise<Pg> {
  const made = await provision();
  const storage = await openStorage(made.url, { poolSize: 24, ...(schema === undefined ? {} : { schema }) });
  expect(storage.capabilities).toEqual({ rowLocks: true, skipLocked: true, concurrentUnits: true, multiProcess: true });
  await storage.createSchema();
  const pg: Pg = {
    url: made.url,
    storage,
    units: [],
    others: [],
    session: null,
    turns: [],
    claims: [],
    claimed: [],
    waiting: null,
    firstCommittedAt: 0,
    finishedAt: 0,
    schemas: new Map(),
  };
  state.set(world, pg);
  world.asyncCleanups.push(async () => {
    for (const unit of [...pg.units, ...pg.others]) {
      await unit.rollback().catch(() => {});
    }
    for (const other of pg.schemas.values()) {
      await other.close();
    }
    await storage.close();
    await made.stop?.();
  });
  return pg;
}

async function unit(pg: Pg, into: ISessionUnitOfWork[] = pg.units): Promise<ISessionUnitOfWork> {
  const uow = await pg.storage.unitOfWork();
  into.push(uow);
  return uow;
}

async function seed(uow: ISessionUnitOfWork, turnState: SessionTurn["state"]): Promise<{ session: Session; turn: SessionTurn }> {
  if ((await uow.sessionTypes.get("chat")) === null) {
    await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  }
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  const turn = newSessionTurn({ sessionId: session.id, originTimelineId: timeline.id, depth: 1, state: turnState });
  await uow.turns.add(turn);
  await uow.timelines.append({ timelineId: timeline.id, turnId: turn.id, depth: 1 });
  return { session, turn };
}

// ── a store ──────────────────────────────────────────────────────────────────────────────────────────────────────────

steps.step("a PostgreSQL store with a committed session", async (world: World) => {
  const pg = await open(world);
  const uow = await pg.storage.unitOfWork();
  const { session } = await seed(uow, SessionTurnState.Pending);
  await uow.commit();
  pg.session = session;
});

steps.step("a PostgreSQL store with {int} pending turns", async (world: World, count: number) => {
  const pg = await open(world);
  const uow = await pg.storage.unitOfWork();
  for (let index = 0; index < count; index += 1) {
    const { turn } = await seed(uow, SessionTurnState.Pending);
    // claimNext takes the longest waiting first: a distinct, increasing time per turn
    turn.lastEventAt = new Date(Date.UTC(2026, 0, 1, 12, 0, index));
    await uow.turns.save(turn);
    pg.turns.push(turn);
  }
  await uow.commit();
});

steps.step("a PostgreSQL store with {int} running turns", async (world: World, count: number) => {
  const pg = await open(world);
  const uow = await pg.storage.unitOfWork();
  for (let index = 0; index < count; index += 1) {
    const { turn } = await seed(uow, SessionTurnState.Running);
    pg.turns.push(turn);
  }
  await uow.commit();
});

// ── (a) a locking read holds the row ─────────────────────────────────────────────────────────────────────────────────

steps.step("the first unit reads the session with a lock", async (world: World) => {
  const pg = pgOf(world);
  const first = await unit(pg);
  expect(await first.sessions.get(pg.session!.id, { lock: true })).not.toBeNull();
});

steps.step("the first unit reads the session", async (world: World) => {
  const pg = pgOf(world);
  const first = await unit(pg);
  expect(await first.sessions.get(pg.session!.id)).not.toBeNull();
});

steps.step("the second unit starts a locking read of the same session", async (world: World) => {
  const pg = pgOf(world);
  const second = await unit(pg);
  const waiting = { done: false, startedAt: Date.now(), promise: Promise.resolve(0) };
  waiting.promise = second.sessions.get(pg.session!.id, { lock: true }).then(() => {
    waiting.done = true;
    pg.finishedAt = Date.now();
    return pg.finishedAt;
  });
  pg.waiting = waiting;
});

steps.step("the second unit is still waiting after {int} ms", async (world: World, ms: number) => {
  const pg = pgOf(world);
  await sleep(ms);
  expect(pg.waiting!.done).toBe(false);
});

steps.step("a third unit reads the session without a lock and is not held up", async (world: World) => {
  const pg = pgOf(world);
  const third = await unit(pg, pg.others);
  const found = await within(5000, "a plain read", third.sessions.get(pg.session!.id));
  expect(found).not.toBeNull();
  await third.commit();
  // it came back while the locking read was still waiting
  expect(pg.waiting!.done).toBe(false);
});

steps.step("the first unit commits", async (world: World) => {
  const pg = pgOf(world);
  pg.firstCommittedAt = Date.now();
  await pg.units[0]!.commit();
});

steps.step("the second unit's read completes after the first unit's commit", async (world: World) => {
  const pg = pgOf(world);
  const finished = await within(10_000, "the second unit's locking read", pg.waiting!.promise);
  expect(finished).toBeGreaterThanOrEqual(pg.firstCommittedAt);
  await pg.units[1]!.commit();
});

steps.step("the second unit waited at least {int} ms", (world: World, ms: number) => {
  const pg = pgOf(world);
  expect(pg.finishedAt - pg.waiting!.startedAt).toBeGreaterThanOrEqual(ms);
});

// ── (b) claimNext under SKIP LOCKED ──────────────────────────────────────────────────────────────────────────────────

steps.step("{int} units each claim the next turn and hold it", async (world: World, count: number) => {
  const pg = pgOf(world);
  const units = await Promise.all(Array.from({ length: count }, async () => await unit(pg)));
  // none commits before all have an answer: a unit that waited for another's lock would never get one
  pg.claims = await within(
    15_000,
    "claimNext",
    Promise.all(units.map(async (uow, index) => await uow.turns.claimNext(`worker-${index}`, new Date()))),
  );
});

steps.step("every one of the {int} units got a different turn without waiting for another", (world: World, count: number) => {
  const pg = pgOf(world);
  expect(pg.claims).toHaveLength(count);
  expect(pg.claims.every((turn) => turn !== null)).toBe(true);
  const ids = pg.claims.map((turn) => turn!.id);
  expect(new Set(ids).size).toBe(count);
  // the longest waiting first, skipping what a unit holds: the `count` oldest are shared out between the units
  const oldest = pg.turns.slice(0, count).map((turn) => turn.id).sort();
  expect([...ids].sort()).toEqual(oldest);
  pg.claimed.push(...ids);
});

steps.step("the {int} units commit", async (world: World, count: number) => {
  const pg = pgOf(world);
  expect(pg.units).toHaveLength(count);
  await Promise.all(pg.units.map(async (uow) => await uow.commit()));
});

steps.step("{int} units claim the next turn, committing each, until none is left", async (world: World, count: number) => {
  const pg = pgOf(world);
  const drain = async (index: number): Promise<void> => {
    const uow = await unit(pg, pg.others);
    for (;;) {
      const turn = await uow.turns.claimNext(`drain-${index}`, new Date());
      await uow.commit();
      if (turn === null) {
        return;
      }
      pg.claimed.push(turn.id);
    }
  };
  await within(30_000, "draining the queue", Promise.all(Array.from({ length: count }, async (_one, index) => await drain(index))));
});

steps.step("every one of the {int} turns was claimed exactly once", async (world: World, count: number) => {
  const pg = pgOf(world);
  expect(pg.claimed).toHaveLength(count);
  expect(new Set(pg.claimed).size).toBe(count);
  expect([...pg.claimed].sort()).toEqual(pg.turns.map((turn) => turn.id).sort());
  // and the database agrees: all running, each held by a worker
  const reader = await pg.storage.unitOfWork();
  for (const turn of pg.turns) {
    expect(await reader.turns.stateOf(turn.id)).toBe(SessionTurnState.Running);
    expect(await reader.turns.holderOf(turn.id)).not.toBeNull();
  }
  await reader.commit();
});

// ── (c) many units writing at once ───────────────────────────────────────────────────────────────────────────────────

steps.step(
  "{int} units each write {int} messages and their journal marks, {int} units to a turn, committing every {int}",
  async (world: World, units: number, each: number, perTurn: number, batch: number) => {
    const pg = pgOf(world);
    const write = async (index: number): Promise<void> => {
      const turn = pg.turns[Math.floor(index / perTurn)]!;
      const lane = index % perTurn;
      const uow = await unit(pg, pg.others);
      for (let step = 0; step < each; step += 1) {
        // the units of a turn take its sequence numbers in turn: lane 0 the even ones, lane 1 the odd ones
        const sequence = step * perTurn + lane;
        const message = aiMessageFromText(AiRole.USER, `message ${sequence} of ${turn.id}`, { id: `${turn.id}-${sequence}` });
        await uow.messages.append(sessionMessageOf(turn.id, sequence, message));
        await uow.events.mark(turn.id, sequence, "message");
        if ((step + 1) % batch === 0) {
          await uow.commit();
        }
      }
      await uow.commit();
    };
    await within(60_000, "the writers", Promise.all(Array.from({ length: units }, async (_one, index) => await write(index))));
  },
);

steps.step("each of the {int} turns holds its {int} messages in sequence order, none lost", async (world: World, turns: number, messages: number) => {
  const pg = pgOf(world);
  expect(pg.turns).toHaveLength(turns);
  const reader = await pg.storage.unitOfWork();
  for (const turn of pg.turns) {
    expect(await reader.messages.count(turn.id)).toBe(messages);
    const held = await reader.messages.ofTurns([turn.id]);
    expect(held.map((one) => one.sequence)).toEqual(Array.from({ length: messages }, (_one, index) => index));
    expect(held.map((one) => one.id)).toEqual(Array.from({ length: messages }, (_one, index) => `${turn.id}-${index}`));
  }
  await reader.commit();
});

steps.step("each turn's journal marks reach {int}", async (world: World, last: number) => {
  const pg = pgOf(world);
  const reader = await pg.storage.unitOfWork();
  for (const turn of pg.turns) {
    expect(await reader.events.last(turn.id)).toBe(last);
    for (let seq = 0; seq <= last; seq += 1) {
      expect(await reader.events.applied(turn.id, seq)).toBe(true);
    }
  }
  await reader.commit();
});

// ── (d) a lost connection ────────────────────────────────────────────────────────────────────────────────────────────

steps.step("the server terminates the backend of every open transaction", async (world: World) => {
  const pg = pgOf(world);
  const admin = new SQL(pg.url, { max: 1 });
  try {
    const killed = (await admin.unsafe(
      `select pg_terminate_backend(pid) as ended from pg_stat_activity
       where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`,
    )) as { ended: boolean }[];
    expect(killed.length).toBeGreaterThanOrEqual(1);
    expect(killed.every((row) => row.ended)).toBe(true);
  } finally {
    await admin.close();
  }
  await sleep(100);
});

steps.step("the first unit's next statement fails with an error that lostConnection recognises", async (world: World) => {
  const pg = pgOf(world);
  const first = pg.units[0]!;
  let caught: unknown = null;
  try {
    await first.sessions.get(pg.session!.id);
  } catch (error) {
    caught = error;
  }
  expect(caught).not.toBeNull();
  expect(first.lostConnection(caught)).toBe(true);
});

steps.step("an ordinary constraint error is not taken for a lost connection", async (world: World) => {
  const pg = pgOf(world);
  const other = await unit(pg, pg.others);
  await other.sessionTypes.add(newSessionType({ code: "dup", name: "One" }));
  let caught: unknown = null;
  try {
    await other.sessionTypes.add(newSessionType({ code: "dup", name: "Two" }));
  } catch (error) {
    caught = error;
  }
  expect(caught).not.toBeNull();
  expect(other.lostConnection(caught)).toBe(false);
  await other.rollback();
});

steps.step("the first unit rolls back", async (world: World) => {
  await pgOf(world).units[0]!.rollback();
});

steps.step("the first unit reads the session again, on a new connection", async (world: World) => {
  const pg = pgOf(world);
  const first = pg.units[0]!;
  const found = await within(10_000, "the read after the rollback", first.sessions.get(pg.session!.id));
  expect(found?.id).toBe(pg.session!.id);
  await first.commit();
});

// ── (e) two schemas in one database ──────────────────────────────────────────────────────────────────────────────────

steps.step("a PostgreSQL database with the schemas {string} and {string}", async (world: World, alpha: string, beta: string) => {
  const pg = await open(world, alpha);
  const second = await openStorage(pg.url, { schema: beta });
  await second.createSchema();
  await second.createSchema(); // safe to repeat
  pg.schemas.set(alpha, pg.storage);
  pg.schemas.set(beta, second);
});

function storeFor(world: World, schema: string): IStorage {
  const found = pgOf(world).schemas.get(schema);
  if (found === undefined) {
    throw new Error(`no store for the schema '${schema}'`);
  }
  return found;
}

steps.step("the {string} store writes a session type {string} named {string}", async (world: World, schema: string, code: string, name: string) => {
  const uow = await storeFor(world, schema).unitOfWork();
  await uow.sessionTypes.add(newSessionType({ code, name }));
  await uow.commit();
});

steps.step("the {string} store has no session type {string}", async (world: World, schema: string, code: string) => {
  const uow = await storeFor(world, schema).unitOfWork();
  expect(await uow.sessionTypes.get(code)).toBeNull();
  await uow.commit();
});

steps.step("the {string} store reads the session type {string} as {string}", async (world: World, schema: string, code: string, name: string) => {
  const uow = await storeFor(world, schema).unitOfWork();
  expect((await uow.sessionTypes.get(code))?.name).toBe(name);
  await uow.commit();
});

steps.step("each schema holds its own session tables and the database's public schema holds none", async (world: World) => {
  const pg = pgOf(world);
  const admin = new SQL(pg.url, { max: 1 });
  try {
    const rows = (await admin.unsafe(
      `select table_schema as s, count(*)::int as n from information_schema.tables
       where table_type = 'BASE TABLE' and table_schema in ('public', 'alpha', 'beta') group by table_schema`,
    )) as { s: string; n: number }[];
    const counts = Object.fromEntries(rows.map((row) => [row.s, row.n]));
    expect(counts["public"] ?? 0).toBe(0);
    expect(counts["alpha"]).toBeGreaterThanOrEqual(25);
    expect(counts["alpha"]).toBe(counts["beta"]);
  } finally {
    await admin.close();
  }
});
