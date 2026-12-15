/**
 * The bus measurement (docs/specs/2026-12-14-events-pubsub-gaps-plan.md, I13 and section 10; report
 * docs/specs/reports/2026-12-15-events-bus-measurement.md).
 *
 * `bun scripts/BusMeasure.ts [--quick] [--backend=libsql|postgres] [--step-timeout-ms=<n>] [--pg-start-ms=<n>]`
 * (`bun run bus:measure`). It runs the real StoredBus, `emitEvent` (through the session repository's `save`) and the storage factory on a temporary
 * data directory: a libSQL file, and the embedded PostgreSQL of the tests when it starts within `--pg-start-ms` (else `SKIPPED: postgres`).
 * No network, no credential, never the application data folder.
 *
 * Sections per backend: latency (commit-to-delivery), amplification (a re-read per event per subscriber, the `changeOf` read of
 * packages/host/src/methods/Changes.ts, with and without the app's debounce), throughput (steps toward 500 events/s), scaling (per-subscriber
 * `canSee` reads at 50 and 200 subscribers), notifications (events per `notification.created`).
 *
 * One line per step with the elapsed seconds, also appended to work/busmeasure/run.log. A section over its budget, or a log that did not grow for
 * 2 minutes, prints `STALE: <step>` and exits 3. The result is written to work/busmeasure/result.json. A lock file allows one run at a time.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventType, type BusEvent, type BusGap } from "@agent-harness/event-bus";
import { NotificationKind } from "@agent-harness/agent";
import { MULTI_PROCESS, openStorage, type IStorage } from "@agent-harness/storage/Storage";
import { createStoredBus, type StoredBus } from "../packages/storage/src/StoredBus";
import { seedSession } from "../tests/db/support";
import { acquireLock, ExitCode, printStale, releaseLock, staleOf, STALE_LIMIT_MS } from "./Golden";
import {
  amplificationVerdict,
  formatStep,
  latencyVerdict,
  parseArgs,
  planOf,
  round,
  scalingVerdict,
  statsOf,
  throughputVerdict,
  type Backend,
  type Plan,
  type Stats,
} from "./busmeasure/Pure";

export const MEASURE_DIR = "work/busmeasure";
const LOG_FILE = `${MEASURE_DIR}/run.log`;
const RESULT_FILE = `${MEASURE_DIR}/result.json`;
const LOCK_FILE = `${MEASURE_DIR}/.lock`;

const T0 = Date.now();
let lastGrowth = Date.now();
let currentStep = "start";

function log(step: string, text: string): void {
  const line = formatStep(Date.now() - T0, step, text);
  console.log(line);
  appendFileSync(LOG_FILE, `${line}\n`);
  lastGrowth = Date.now();
}

function stale(step: string): never {
  printStale(step, (line) => {
    console.error(line);
    appendFileSync(LOG_FILE, `${line}\n`);
  });
  releaseLock(LOCK_FILE);
  process.exit(ExitCode.Stale);
}

async function within<T>(step: string, ms: number, body: () => Promise<T>): Promise<T> {
  currentStep = step;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("budget")), ms);
  });
  try {
    return await Promise.race([body(), budget]);
  } catch (error) {
    if (error instanceof Error && error.message === "budget") stale(step);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------------------------

type Store = { storage: IStorage; bus: StoredBus; close: () => Promise<void> };
type Opener = (poolSize: number) => Promise<{ url: string; stop: () => Promise<void> }>;

async function openStore(opener: Opener, poolSize: number, pollMs: number): Promise<Store> {
  const where = await opener(poolSize);
  const storage = await openStorage(where.url, { ...MULTI_PROCESS, poolSize });
  await storage.createSchema();
  const bus = await createStoredBus(storage, { pollMs });
  return {
    storage,
    bus,
    async close() {
      await bus.close().catch(() => undefined);
      await storage.close().catch(() => undefined);
      await where.stop().catch(() => undefined);
    },
  };
}

function libsqlOpener(): Opener {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "busmeasure-"));
    return {
      url: `libsql:${join(dir, "bus.db").replaceAll("\\", "/")}`,
      stop: async () => {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // a file still held on Windows: the temporary folder is left
        }
      },
    };
  };
}

function postgresOpener(): Opener {
  return async () => {
    const { provision } = await import("../tests/bdd/storage/postgres");
    const made = await provision();
    return { url: made.url, stop: made.stop ?? (async () => undefined) };
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const SESSION_TOPIC = [EventType.SessionUpdated];

async function inUnit<T>(storage: IStorage, body: (uow: Awaited<ReturnType<IStorage["unitOfWork"]>>) => Promise<T>): Promise<T> {
  const uow = await storage.unitOfWork();
  try {
    const out = await body(uow);
    await uow.commit();
    return out;
  } catch (error) {
    await uow.rollback().catch(() => undefined);
    throw error;
  }
}

async function seedSessions(storage: IStorage, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    ids.push(await inUnit(storage, async (uow) => (await seedSession(uow)).session.id));
  }
  return ids;
}

/** `emitEvent` through the repository: saving a session appends `session.updated` in the same transaction. */
async function touch(storage: IStorage, id: string): Promise<void> {
  await inUnit(storage, async (uow) => {
    const session = await uow.sessions.get(id);
    if (session !== null) await uow.sessions.save(session);
  });
}

/** The send times of the events of each session, in order: subscriber `n` pairs its n-th event of a session with the n-th send. */
class SendLog {
  private readonly times = new Map<string, number[]>();
  record(id: string): void {
    const list = this.times.get(id) ?? [];
    list.push(performance.now());
    this.times.set(id, list);
  }
  at(id: string, index: number): number | undefined {
    return this.times.get(id)?.[index];
  }
}

type Subscribers = { stop: () => Promise<void> };

/** `count` live subscriptions; `onEvent(subscriber, event)` runs for each event. Resolves once they are all listening. */
async function startSubscribers(bus: StoredBus, count: number, topic: string[], onEvent: (subscriber: number, event: BusEvent) => void): Promise<Subscribers> {
  const abort = new AbortController();
  const loops: Promise<void>[] = [];
  for (let i = 0; i < count; i++) {
    loops.push(
      (async () => {
        for await (const item of bus.subscribe(topic, { signal: abort.signal })) {
          if ("kind" in item && (item as BusGap).kind === "gap") continue;
          onEvent(i, item as BusEvent);
        }
      })(),
    );
  }
  await Bun.sleep(400);
  return {
    async stop() {
      abort.abort();
      await Promise.race([Promise.all(loops), Bun.sleep(2000)]);
    },
  };
}

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await Bun.sleep(10);
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------

export type LatencyResult = { subscribers: number; events: number; delivered: number; ms: Stats };

async function latency(store: Store, plan: Plan): Promise<LatencyResult> {
  const ids = await seedSessions(store.storage, plan.sessions);
  const sent = new SendLog();
  const counts: Map<string, number>[] = Array.from({ length: plan.users }, () => new Map());
  const samples: number[] = [];
  const subs = await startSubscribers(store.bus, plan.users, SESSION_TOPIC, (subscriber, event) => {
    const id = String(event.data["session_id"] ?? "");
    const map = counts[subscriber] as Map<string, number>;
    const index = map.get(id) ?? 0;
    map.set(id, index + 1);
    const at = sent.at(id, index);
    if (at !== undefined) samples.push(performance.now() - at);
  });
  for (let i = 0; i < plan.latencyEvents; i++) {
    const id = ids[i % ids.length] as string;
    sent.record(id);
    await touch(store.storage, id);
    await Bun.sleep(plan.latencyGapMs);
    if (i % 20 === 19) log("latency", `${i + 1}/${plan.latencyEvents} events sent`);
  }
  const expected = plan.latencyEvents * plan.users;
  await until(() => samples.length >= expected, 10_000);
  await subs.stop();
  return { subscribers: plan.users, events: plan.latencyEvents, delivered: samples.length, ms: statsOf(samples) };
}

export type FanoutResult = {
  subscribers: number;
  debounceMs: number;
  events: number;
  sentPerSec: number;
  reads: number;
  readsPerEventPerSubscriber: number;
  bytes: number;
  bytesPerEventPerSubscriber: number;
  readMs: Stats;
  /** From the commit of an event to the end of the re-read of its subscriber. */
  lagMs: Stats;
  /** From one event to the end of the re-reads of all its subscribers (the fan-out). */
  fanoutMs: Stats;
  complete: boolean;
};

/**
 * Writers save sessions at `eventsPerSec` for `seconds`; every subscriber re-reads the session its event names (the `changeOf` read, which
 * is also the `canSee` read of Watches), at once or, with `debounceMs`, once per session per window (the app's invalidation).
 */
async function fanout(store: Store, subscribers: number, eventsPerSec: number, seconds: number, debounceMs: number, sessions: number, step: string): Promise<FanoutResult> {
  const ids = await seedSessions(store.storage, sessions);
  const sent = new SendLog();
  const seen: Map<string, number>[] = Array.from({ length: subscribers }, () => new Map());
  const pending: Map<string, number>[] = Array.from({ length: subscribers }, () => new Map());
  const timers: (ReturnType<typeof setTimeout> | null)[] = Array.from({ length: subscribers }, () => null);
  const readMs: number[] = [];
  const lagMs: number[] = [];
  let reads = 0;
  let bytes = 0;
  let inFlight = 0;

  const read = async (id: string, from: number): Promise<void> => {
    inFlight += 1;
    const started = performance.now();
    const session = await inUnit(store.storage, async (uow) => await uow.sessions.get(id));
    const ended = performance.now();
    reads += 1;
    bytes += JSON.stringify(session).length;
    readMs.push(ended - started);
    lagMs.push(ended - from);
    inFlight -= 1;
  };
  let handled = 0;
  const subs = await startSubscribers(store.bus, subscribers, SESSION_TOPIC, (subscriber, event) => {
    const id = String(event.data["session_id"] ?? "");
    const map = seen[subscriber] as Map<string, number>;
    const index = map.get(id) ?? 0;
    map.set(id, index + 1);
    handled += 1;
    const from = sent.at(id, index) ?? performance.now();
    if (debounceMs <= 0) {
      void read(id, from);
      return;
    }
    const wait = pending[subscriber] as Map<string, number>;
    if (!wait.has(id)) wait.set(id, from);
    timers[subscriber] ??= setTimeout(() => {
      timers[subscriber] = null;
      const batch = [...wait.entries()];
      wait.clear();
      for (const [sessionId, first] of batch) void read(sessionId, first);
    }, debounceMs);
  });

  const total = Math.round(eventsPerSec * seconds);
  const begin = performance.now();
  let issued = 0;
  let writes = 0;
  let nextBeat = begin + 2000;
  while (issued < total) {
    const due = Math.min(total, Math.floor(((performance.now() - begin) / 1000) * eventsPerSec) + 1);
    while (issued < due && writes < 16) {
      const id = ids[issued % ids.length] as string;
      sent.record(id);
      issued += 1;
      writes += 1;
      void touch(store.storage, id).finally(() => {
        writes -= 1;
      });
    }
    if (performance.now() > nextBeat) {
      log(step, `${issued}/${total} events written, ${reads} re-reads`);
      nextBeat += 2000;
    }
    await Bun.sleep(5);
  }
  const wrote = performance.now() - begin;
  await until(() => writes === 0, 20_000);
  const expectedHandled = total * subscribers;
  const complete = await until(() => handled >= expectedHandled && inFlight === 0, 20_000);
  if (debounceMs > 0) await Bun.sleep(debounceMs + 100);
  await until(() => inFlight === 0, 10_000);
  await subs.stop();
  for (const timer of timers) if (timer !== null) clearTimeout(timer);
  const fan: number[] = [];
  const lagSorted = lagMs;
  // Fan-out per event is the lag of the slowest of `subscribers` reads: take the maximum of each group of `subscribers` lags in arrival order.
  for (let i = 0; i + subscribers <= lagSorted.length; i += subscribers) fan.push(Math.max(...lagSorted.slice(i, i + subscribers)));
  const perEventSub = Math.max(1, total * subscribers);
  return {
    subscribers,
    debounceMs,
    events: total,
    sentPerSec: round(total / (wrote / 1000)),
    reads,
    readsPerEventPerSubscriber: round(reads / perEventSub, 3),
    bytes,
    bytesPerEventPerSubscriber: round(bytes / perEventSub, 1),
    readMs: statsOf(readMs),
    lagMs: statsOf(lagMs),
    fanoutMs: statsOf(fan),
    complete,
  };
}

export type ThroughputStep = { targetPerSec: number; sentPerSec: number; deliveredPerSec: number; sent: number; delivered: number; lagMs: Stats; drainMs: number };

async function throughput(store: Store, plan: Plan, step: string): Promise<ThroughputStep[]> {
  const out: ThroughputStep[] = [];
  for (const rate of plan.throughputRates) {
    const sentAt = new Map<string, number>();
    const lag: number[] = [];
    let delivered = 0;
    const subs = await startSubscribers(store.bus, 1, [EventType.SessionUpdated], (_s, event) => {
      delivered += 1;
      const at = sentAt.get(String(event.data["n"] ?? ""));
      if (at !== undefined) lag.push(performance.now() - at);
    });
    const total = rate * plan.throughputSeconds;
    const begin = performance.now();
    let issued = 0;
    let flying = 0;
    let beat = begin + 2000;
    while (issued < total) {
      const due = Math.min(total, Math.floor(((performance.now() - begin) / 1000) * rate) + 1);
      while (issued < due && flying < 32) {
        const key = `${rate}-${issued}`;
        sentAt.set(key, performance.now());
        issued += 1;
        flying += 1;
        void store.bus
          .publish({ type: EventType.SessionUpdated, source: "bus-measure", subject: key, data: { n: key } })
          .finally(() => {
            flying -= 1;
          });
      }
      if (performance.now() > beat) {
        log(step, `${rate}/s: ${issued}/${total} sent, ${delivered} delivered`);
        beat += 2000;
      }
      await Bun.sleep(2);
    }
    const wrote = performance.now() - begin;
    await until(() => flying === 0, 20_000);
    const drainStart = performance.now();
    await until(() => delivered >= issued, 20_000);
    const drain = performance.now() - drainStart;
    await subs.stop();
    out.push({ targetPerSec: rate, sentPerSec: round(issued / (wrote / 1000)), deliveredPerSec: round(delivered / ((performance.now() - begin) / 1000)), sent: issued, delivered, lagMs: statsOf(lag), drainMs: round(drain) });
    log(step, `${rate}/s target: sent ${out.at(-1)?.sentPerSec}/s, lag p95 ${round(out.at(-1)?.lagMs.p95 ?? Number.NaN)} ms, drain ${round(drain)} ms`);
  }
  return out;
}

export type NotificationRow = { recipients: number; events: number; bytes: number; evaluations: number; deliveries: number };

/**
 * The emission shape of packages/notifications/src/Service.ts: one `notification.created` per recipient (ids only), read by every subscriber,
 * of which only the recipient's passes `mayReceive` (packages/host/src/methods/Events.ts). The service itself is not run.
 */
async function notifications(store: Store, plan: Plan): Promise<NotificationRow[]> {
  const rows: NotificationRow[] = [];
  const topic = [EventType.NotificationCreated];
  for (const recipients of plan.notificationRecipients) {
    const people = Array.from({ length: plan.users }, (_, i) => `person-${i}`);
    let evaluations = 0;
    let deliveries = 0;
    let bytes = 0;
    const subs = await startSubscribers(store.bus, plan.users, topic, (subscriber, event) => {
      evaluations += 1;
      if (event.data["recipient_id"] === people[subscriber]) deliveries += 1;
      if (subscriber === 0) bytes += JSON.stringify(event.data).length;
    });
    const id = `n-${recipients}`;
    for (let r = 0; r < recipients; r++) {
      await store.bus.publish({
        type: EventType.NotificationCreated,
        source: "bus-measure",
        subject: id,
        data: { notification_id: id, kind: NotificationKind.EventsLost, session_id: null, recipient_id: people[r % people.length], os_client_id: null },
      });
    }
    await until(() => evaluations >= recipients * plan.users, 10_000);
    await subs.stop();
    rows.push({ recipients, events: recipients, bytes, evaluations, deliveries });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------

export type BackendResult = {
  backend: Backend;
  status: "measured" | "skipped";
  reason?: string;
  latency?: LatencyResult;
  amplification?: FanoutResult[];
  throughput?: ThroughputStep[];
  scaling?: FanoutResult[];
  notifications?: NotificationRow[];
  verdicts?: Record<string, string>;
};

async function runBackend(backend: Backend, plan: Plan, stepTimeoutMs: number, pgStartMs: number): Promise<BackendResult> {
  const opener = backend === "libsql" ? libsqlOpener() : postgresOpener();
  // libSQL has no wake-up: the readers poll the head; PostgreSQL wakes on NOTIFY (the poll is a safety net)
  const pollMs = backend === "libsql" ? 50 : 1000;
  const poolSize = backend === "libsql" ? 4 : 12;
  const open = async (step: string): Promise<Store> => {
    const limit = backend === "postgres" ? pgStartMs : stepTimeoutMs;
    try {
      return await within(`${backend}/${step}/open`, limit, async () => await openStore(opener, poolSize, pollMs));
    } catch (error) {
      throw new Error(`open: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  };
  const result: BackendResult = { backend, status: "measured" };
  const section = async <T>(name: string, body: (store: Store) => Promise<T>): Promise<T> => {
    const step = `${backend}/${name}`;
    log(step, "start");
    const store = await open(name);
    try {
      const value = await within(step, stepTimeoutMs, async () => await body(store));
      log(step, "done");
      return value;
    } finally {
      await store.close();
    }
  };
  try {
    result.latency = await section("latency", async (store) => await latency(store, plan));
    log(`${backend}/latency`, `${result.latency.subscribers} subscribers, ${result.latency.delivered} deliveries, p50 ${round(result.latency.ms.p50)} ms, p95 ${round(result.latency.ms.p95)} ms`);
    result.amplification = await section("amplification", async (store) => {
      const rows: FanoutResult[] = [];
      for (const debounceMs of [0, plan.debounceMs]) {
        rows.push(await fanout(store, plan.users, plan.users * plan.eventsPerUserPerSec, plan.amplificationSeconds, debounceMs, plan.sessions, `${backend}/amplification`));
        const row = rows.at(-1) as FanoutResult;
        log(`${backend}/amplification`, `debounce ${debounceMs} ms: ${row.reads} re-reads, ${row.readsPerEventPerSubscriber}/event/subscriber, read p95 ${round(row.readMs.p95)} ms`);
      }
      return rows;
    });
    result.throughput = await section("throughput", async (store) => await throughput(store, plan, `${backend}/throughput`));
    result.scaling = await section("scaling", async (store) => {
      const rows: FanoutResult[] = [];
      for (const count of plan.scalingSubscribers) {
        rows.push(await fanout(store, count, plan.scalingEventsPerSec, Math.max(1, plan.scalingEvents / plan.scalingEventsPerSec), 0, plan.sessions, `${backend}/scaling`));
        const row = rows.at(-1) as FanoutResult;
        log(`${backend}/scaling`, `${count} subscribers: fan-out p95 ${round(row.fanoutMs.p95)} ms, read p95 ${round(row.readMs.p95)} ms`);
      }
      return rows;
    });
    result.notifications = await section("notifications", async (store) => await notifications(store, plan));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (backend === "postgres" && result.latency === undefined) {
      log(`${backend}`, `SKIPPED: postgres (${message})`);
      return { backend, status: "skipped", reason: message };
    }
    throw error;
  }
  const worst = (rows: FanoutResult[] | undefined, pick: (row: FanoutResult) => number): number => Math.max(...(rows ?? []).map(pick), Number.NEGATIVE_INFINITY);
  const bestRate = (result.throughput ?? []).reduce<ThroughputStep | undefined>((best, step) => (best === undefined || step.deliveredPerSec > best.deliveredPerSec ? step : best), undefined);
  result.verdicts = {
    latency: latencyVerdict(result.latency?.ms.p95 ?? Number.NaN),
    amplification: amplificationVerdict(worst(result.amplification, (r) => r.readMs.p95)),
    throughput: throughputVerdict(bestRate?.deliveredPerSec ?? 0, bestRate?.lagMs.p95 ?? Number.NaN),
    scaling: scalingVerdict(Math.max(...plan.scalingSubscribers), worst(result.scaling?.filter((r) => r.subscribers === Math.max(...plan.scalingSubscribers)), (r) => r.fanoutMs.p95)),
  };
  return result;
}

export async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    console.error(parsed.error);
    return ExitCode.Precondition;
  }
  const { args } = parsed;
  mkdirSync(MEASURE_DIR, { recursive: true });
  if (!acquireLock(LOCK_FILE)) {
    console.error("another bus measurement is running (work/busmeasure/.lock)");
    return ExitCode.Precondition;
  }
  const plan = planOf(args.quick);
  const watcher = setInterval(() => {
    if (staleOf(lastGrowth, Date.now(), STALE_LIMIT_MS)) stale(currentStep);
  }, 10_000);
  const results: BackendResult[] = [];
  try {
    log("run", `${args.quick ? "quick" : "full"}, backends ${args.backends.join(", ")}, ${plan.users} users`);
    for (const backend of args.backends) {
      try {
        results.push(await runBackend(backend, plan, args.stepTimeoutMs, args.pgStartMs));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log(backend, `FAILED: ${message}`);
        results.push({ backend, status: "skipped", reason: message });
        if (backend === "libsql") return ExitCode.Fail;
      }
    }
    writeFileSync(RESULT_FILE, JSON.stringify({ quick: args.quick, plan, results, at: new Date().toISOString() }, null, 2));
    log("run", `result written to ${RESULT_FILE}`);
    return ExitCode.Pass;
  } finally {
    clearInterval(watcher);
    releaseLock(LOCK_FILE);
  }
}

if (import.meta.main) {
  mkdirSync(MEASURE_DIR, { recursive: true });
  const code = await main(process.argv.slice(2));
  process.exit(code);
}
