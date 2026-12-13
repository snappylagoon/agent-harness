import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { DEFERRED, PACKAGES, type IStorage, loadAdapter, openStorage } from "@agent-harness/storage/Storage";
import { CONSTRAINT_PREFIX } from "@agent-harness/storage/orm/mikro/Columns";
import { ENTITY_OF_RECORD } from "@agent-harness/storage/orm/mikro/Entities";
import { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { SessionTurnState, newSession, newSessionTimeline, newSessionTurn, newSessionType } from "@agent-harness/sessions/records/index";
import type { Session, SessionTurn } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { steps } from "./Steps";
import { World } from "./World";

// The MikroORM-only scenarios (storage_mikro.feature). They own their store: the same provisioning as the conformance
// scenarios (tests/bdd/storage/libsql.ts: a libSQL file) and the `mikro` ORM.

type MikroStore = {
  readonly url: string;
  readonly first: IStorage;
  second: IStorage | null;
  session: Session | null;
  turn: SessionTurn | null;
  /** What the scenario read, in order. */
  reads: Session[];
  loaded: SessionTurn | null;
  claims: unknown[];
  savedAt: Date | null;
  handedIn: { readonly keys: string[]; readonly session: Session } | null;
};

const stores = new WeakMap<World, MikroStore>();

function storeOf(world: World): MikroStore {
  const store = stores.get(world);
  if (store === undefined) {
    throw new Error("no store: add 'Given a mikro store ...'");
  }
  return store;
}

// These scenarios are about what an ORM with an identity map does with a stale read: two units hold a read open at once on two connections. That is
// what deferred transactions are (a reader that holds no write lock); with the default BEGIN IMMEDIATE the second would wait for the first (docs/SQLITE.md).
async function secondOf(store: MikroStore): Promise<IStorage> {
  store.second ??= await openStorage(store.url, DEFERRED);
  return store.second;
}

async function open(world: World): Promise<MikroStore> {
  const provisioned = (await import("./storage/libsql")) as { provision(): Promise<{ url: string; stop?: () => Promise<void> }> };
  const made = await provisioned.provision();
  const first = await openStorage(made.url, DEFERRED);
  await first.createSchema();
  const store: MikroStore = {
    url: made.url,
    first,
    second: null,
    session: null,
    turn: null,
    reads: [],
    loaded: null,
    claims: [],
    savedAt: null,
    handedIn: null,
  };
  stores.set(world, store);
  world.asyncCleanups.push(async () => {
    await store.second?.close();
    await first.close();
    await made.stop?.();
  });
  return store;
}

async function ensureType(uow: ISessionUnitOfWork): Promise<void> {
  if ((await uow.sessionTypes.get("chat")) === null) {
    await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  }
}

async function addSession(uow: ISessionUnitOfWork, title: string): Promise<Session> {
  await ensureType(uow);
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann", title });
  await uow.sessions.add(session);
  return session;
}

async function addTurn(uow: ISessionUnitOfWork, session: Session, extra: Partial<SessionTurn> = {}): Promise<SessionTurn> {
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  const turn = newSessionTurn({ sessionId: session.id, originTimelineId: timeline.id, depth: 1, state: SessionTurnState.Pending, ...extra });
  await uow.turns.add(turn);
  await uow.timelines.append({ timelineId: timeline.id, turnId: turn.id, depth: 1 });
  return turn;
}

function managed(uow: ISessionUnitOfWork): number {
  expect(uow).toBeInstanceOf(MikroSessionUnitOfWork);
  return (uow as MikroSessionUnitOfWork).managed;
}

function isPlain(value: unknown): boolean {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

// ── a store ───────────────────────────────────────────────────────────────────────────────────────────────────────────

steps.step("a mikro store with a session titled {string}", async (world: World, title: string) => {
  const store = await open(world);
  const uow = await store.first.unitOfWork();
  store.session = await addSession(uow, title);
  await uow.commit();
});

steps.step("a mikro store with no sessions", async (world: World) => {
  await open(world);
});

steps.step("a mikro store with a pending turn", async (world: World) => {
  const store = await open(world);
  const uow = await store.first.unitOfWork();
  store.session = await addSession(uow, "t");
  store.turn = await addTurn(uow, store.session);
  await uow.commit();
});

steps.step("a second connection to the mikro store", async (world: World) => {
  await secondOf(storeOf(world));
});

// ── (a) the identity map does not leak a stale entity ────────────────────────────────────────────────────────────────────

steps.step("the first connection reads the session and commits", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const found = await uow.sessions.get(store.session!.id);
  expect(found).not.toBeNull();
  store.reads.push(found!);
  await uow.commit();
});

steps.step("the second connection retitles the session to {string} and commits", async (world: World, title: string) => {
  const store = storeOf(world);
  const uow = await (await secondOf(store)).unitOfWork();
  const found = await uow.sessions.get(store.session!.id);
  found!.title = title;
  await uow.sessions.save(found!);
  await uow.commit();
});

steps.step("the first connection reads the session again", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const found = await uow.sessions.get(store.session!.id);
  store.reads.push(found!);
  await uow.commit();
});

steps.step("the first read still shows {string}", (world: World, title: string) => {
  expect(storeOf(world).reads[0]!.title).toBe(title);
});

steps.step("the second read shows {string}", (world: World, title: string) => {
  expect(storeOf(world).reads[1]!.title).toBe(title);
});

steps.step("the two reads are different objects", (world: World) => {
  const reads = storeOf(world).reads;
  expect(reads[0]).not.toBe(reads[1]);
});

steps.step("MikroORM's identity map holds nothing", async (world: World) => {
  const store = storeOf(world);
  expect(managed(await store.first.unitOfWork())).toBe(0);
  if (store.second !== null) {
    expect(managed(await store.second.unitOfWork())).toBe(0);
  }
});

// ── (b) a rolled-back unit leaves nothing behind ────────────────────────────────────────────────────────────────────────

steps.step("the first connection adds a session titled {string}, reads it back, and rolls back", async (world: World, title: string) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const added = await addSession(uow, title);
  expect(await uow.sessions.get(added.id)).not.toBeNull(); // visible inside its own unit, committed or not
  await uow.rollback();
});

steps.step("the first connection finds only the session titled {string}", async (world: World, title: string) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  expect(await uow.sessions.countOfType("chat")).toBe(1);
  const found = await uow.sessions.get(store.session!.id);
  await uow.commit();
  expect(found!.title).toBe(title);
});

// ── (c) plain objects in, plain objects out ─────────────────────────────────────────────────────────────────────────────

const TITLE = "Zażółć gęślą jaźń 🚀 日本語 — “quotes”\nand a tab\t";
const WHEN = new Date("2031-02-03T04:05:06.789Z");
const BYTES = new Uint8Array([0, 1, 2, 254, 255]);

steps.step("the first connection writes a session and a turn made of plain objects, and commits", async (world: World) => {
  const store = await storeOf(world);
  const uow = await store.first.unitOfWork();
  await ensureType(uow);
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann", title: TITLE, labels: { team: "core", "odd key": "v" } });
  const keys = Object.keys(session);
  await uow.sessions.add(session);
  store.handedIn = { keys, session };
  store.session = session;
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  const turn = newSessionTurn({
    sessionId: session.id,
    originTimelineId: timeline.id,
    depth: 1,
    snapshot: { when: WHEN, bytes: BYTES, nested: { list: [1, 2, 3], nothing: null }, looksLikeADate: "2031-02-03T04:05:06.789Z" },
    startedAt: WHEN,
  });
  await uow.turns.add(turn);
  store.turn = turn;
  await uow.commit();
});

steps.step("the record handed in is still a plain object with the fields it had", (world: World) => {
  const handed = storeOf(world).handedIn!;
  expect(isPlain(handed.session)).toBe(true);
  // `add` stamps createdAt and updatedAt, which were already fields
  expect(Object.keys(handed.session)).toEqual(handed.keys);
});

steps.step("the second connection reads them back as plain objects, not entity class instances", async (world: World) => {
  const store = storeOf(world);
  const uow = await (await secondOf(store)).unitOfWork();
  const session = await uow.sessions.get(store.session!.id);
  const turn = await uow.turns.get(store.turn!.id);
  await uow.commit();
  expect(isPlain(session)).toBe(true);
  expect(isPlain(turn)).toBe(true);
  expect(isPlain(session!.labels)).toBe(true);
  expect(Object.keys(session!).sort()).toEqual(Object.keys(store.session!).sort());
  expect(Object.keys(turn!).sort()).toEqual(Object.keys(store.turn!).sort());
  store.reads = [session!];
  store.loaded = turn!;
});

steps.step("the dates, the unicode text and the JSON, a Date and bytes inside it included, are intact", (world: World) => {
  const store = storeOf(world);
  const session = store.reads[0]!;
  const turn = store.loaded!;
  expect(session.title).toBe(TITLE);
  expect(session.labels).toEqual({ team: "core", "odd key": "v" });
  expect(session.createdAt).toBeInstanceOf(Date);
  expect(session.createdAt!.getTime()).toBe(store.session!.createdAt!.getTime());
  expect(turn.startedAt).toBeInstanceOf(Date);
  expect(turn.startedAt!.getTime()).toBe(WHEN.getTime());
  expect(turn.endedAt).toBeNull();
  expect(turn.causeDetail).toBeNull();
  const snapshot = turn.snapshot as { when: Date; bytes: Uint8Array; nested: unknown; looksLikeADate: string };
  expect(snapshot.when).toBeInstanceOf(Date);
  expect(snapshot.when.getTime()).toBe(WHEN.getTime());
  expect(snapshot.bytes).toBeInstanceOf(Uint8Array);
  expect([...snapshot.bytes]).toEqual([...BYTES]);
  expect(snapshot.nested).toEqual({ list: [1, 2, 3], nothing: null });
  expect(snapshot.looksLikeADate).toBe("2031-02-03T04:05:06.789Z");
});

// ── (d) claim is one conditional update ────────────────────────────────────────────────────────────────────────────────

steps.step("both connections read the turn, then the first claims it and commits, then the second claims it", async (world: World) => {
  const store = storeOf(world);
  const units = [await store.first.unitOfWork(), await (await secondOf(store)).unitOfWork()];
  // both hold the turn as an object, and the second's snapshot of the database starts here, before the first's claim
  for (const uow of units) {
    const loaded = await uow.turns.get(store.turn!.id);
    expect(loaded!.state).toBe(SessionTurnState.Pending);
  }
  store.claims = [];
  for (const [who, uow] of units.entries()) {
    try {
      store.claims.push(await uow.turns.claim(store.turn!.id, `worker-${who}`, new Date(1_000 + who)));
      await uow.commit();
    } catch (error) {
      store.claims.push(error); // a stale snapshot may refuse to write (SQLITE_BUSY_SNAPSHOT): that is not a win either
      await uow.rollback();
    }
  }
});

steps.step("exactly one claim won", (world: World) => {
  const claims = storeOf(world).claims;
  expect(claims.filter((one) => one === true)).toHaveLength(1);
  expect(claims[0]).toBe(true);
});

steps.step("the turn is held by the first worker, from a claim that kept its start time", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const turn = await uow.turns.get(store.turn!.id);
  await uow.commit();
  expect(turn!.state).toBe(SessionTurnState.Running);
  expect(turn!.claimedBy).toBe("worker-0");
  expect(turn!.startedAt!.getTime()).toBe(1_000);
  expect(turn!.lastEventAt!.getTime()).toBe(1_000);
});

steps.step("the first connection loads the turn, claims it, and looks at the loaded turn", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const loaded = await uow.turns.get(store.turn!.id);
  expect(loaded!.state).toBe(SessionTurnState.Pending);
  expect(await uow.turns.claim(store.turn!.id, "worker-0", new Date())).toBe(true);
  store.loaded = loaded;
  await uow.commit();
});

steps.step("the loaded turn is running and held by {string}", (world: World, worker: string) => {
  const loaded = storeOf(world).loaded!;
  expect(loaded.state).toBe(SessionTurnState.Running);
  expect(loaded.claimedBy).toBe(worker);
});

// ── (e) save after a change ────────────────────────────────────────────────────────────────────────────────────────────────

steps.step("the session is changed to {string} and the unit commits without a save", async (world: World, title: string) => {
  const store = storeOf(world);
  store.session!.title = title;
  const uow = await store.first.unitOfWork();
  await uow.commit();
});

async function stored(store: MikroStore): Promise<Session> {
  const uow = await (await secondOf(store)).unitOfWork();
  const found = await uow.sessions.get(store.session!.id);
  await uow.commit();
  return found!;
}

steps.step("the stored session is titled {string}", async (world: World, title: string) => {
  const store = storeOf(world);
  expect((await stored(store)).title).toBe(title);
});

steps.step("the session is saved after being changed to {string}", async (world: World, title: string) => {
  const store = storeOf(world);
  store.savedAt = store.session!.updatedAt;
  store.session!.title = title;
  const uow = await store.first.unitOfWork();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await uow.sessions.save(store.session!);
  await uow.commit();
});

steps.step("the stored session is titled {string} and its updatedAt moved on", async (world: World, title: string) => {
  const store = storeOf(world);
  const found = await stored(store);
  expect(found.title).toBe(title);
  expect(found.updatedAt!.getTime()).toBeGreaterThan(store.savedAt!.getTime());
});

steps.step("saving a session that was never added changes nothing and does not fail", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const ghost = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann", title: "ghost" });
  await uow.sessions.save(ghost);
  expect(await uow.sessions.get(ghost.id)).toBeNull();
  await uow.commit();
});

// ── the mapping, and the lazy load ─────────────────────────────────────────────────────────────────────────────────────

steps.step("no record field lacks an entity property and no entity property lacks a record field", () => {
  for (const [record, mapped] of Object.entries(ENTITY_OF_RECORD)) {
    // a constraint property (`fk_...`) only makes the database declare a foreign key: it is no field of the record
    const properties = Object.keys(mapped.entity.meta.properties).filter((name) => !name.startsWith(CONSTRAINT_PREFIX)).sort();
    expect({ record, fields: [...mapped.fields].sort() }).toEqual({ record, fields: properties });
  }
});

function modulesAfter(script: string): { stdout: string; status: number | null; stderr: string } {
  const run = spawnSync(process.execPath, ["-e", script], { cwd: join(import.meta.dir, "..", ".."), encoding: "utf8" });
  return { stdout: run.stdout, status: run.status, stderr: run.stderr };
}

const LOADED = `const loaded = (name) => Object.keys(require.cache).filter((path) => path.replaceAll("\\\\", "/").includes(name)).length;`;

steps.step("opening the default storage loads no PostgreSQL or SQLite driver", () => {
  const run = modulesAfter(`${LOADED}
    const { openStorage } = await import("@agent-harness/storage/Storage");
    const storage = await openStorage("libsql::memory:");
    await storage.createSchema();
    console.log("pg=" + loaded("@mikro-orm/postgresql") + " sqlite=" + loaded("@mikro-orm/sqlite") + " mikro=" + (loaded("@mikro-orm") > 0));
    await storage.close();`);
  expect(run.stderr).toBe("");
  expect(run.stdout.trim()).toBe("pg=0 sqlite=0 mikro=true");
});

steps.step("opening a SQLite store loads the SQLite driver and still no PostgreSQL one", () => {
  const run = modulesAfter(`${LOADED}
    const { openStorage } = await import("@agent-harness/storage/Storage");
    const storage = await openStorage("sqlite::memory:");
    console.log("sqlite=" + (loaded("@mikro-orm/sqlite") > 0) + " pg=" + loaded("@mikro-orm/postgresql"));
    await storage.close();`);
  expect(run.stderr).toBe("");
  expect(run.stdout.trim()).toBe("sqlite=true pg=0");
});

steps.step("opening a PostgreSQL store loads the PostgreSQL driver", () => {
  const run = modulesAfter(`${LOADED}
    const { loadAdapter } = await import("@agent-harness/storage/Storage");
    await loadAdapter("postgres");
    console.log("pg=" + (loaded("@mikro-orm/postgresql") > 0));`);
  expect(run.stdout.trim()).toBe("pg=true");
});

steps.step("asking for a database whose package is not installed fails telling how to install it", async () => {
  const registry = PACKAGES as Record<string, string>;
  registry["absent"] = "storage-absent-for-this-test";
  try {
    await expect(loadAdapter("absent")).rejects.toThrow(/storage-absent-for-this-test.*bun install/);
  } finally {
    delete registry["absent"];
  }
});

steps.step("opening {string} fails saying a libSQL server is not supported", async (_world: unknown, url: string) => {
  await expect(openStorage(url)).rejects.toThrow(/libSQL server .* is not supported/);
});
