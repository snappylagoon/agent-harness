import { afterEach, expect, test } from "bun:test";
import { MemoryBus, EventType, isBusGap, abortableSleep } from "@agent-harness/event-bus";
import type { MemoryBusOptions } from "@agent-harness/event-bus";
import { AiCallerSchema, SelfEditPhase as P, selfEditDiscoveryHintSchema, selfEditDiscoveryHintOf, selfEditDiscoveryPageSchema } from "@agent-harness/core";
import type { SelfEditDiscoveryHint } from "@agent-harness/core";
import { discoverSelfEditJobs, SelfEditDriverDiscoveryState as S } from "../../scripts/selfedit/DriverDiscovery";
import type { SelfEditDriverDiscovery, SelfEditDriverDiscoveryPorts } from "../../scripts/selfedit/DriverDiscovery";
import { openTestStore, until } from "../event-bus/StoreSupport";
import { seedSession } from "../db/support";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { createStoredBus } from "@agent-harness/storage";

const observations = new Set<SelfEditDriverDiscovery>();
afterEach(async () => { for (const owner of observations) await owner.close(); observations.clear(); });
const hint = (jobId: string, revision = 0, phase: SelfEditDiscoveryHint["phase"] = P.Requested): SelfEditDiscoveryHint => ({ jobId, sessionId: `session-${jobId}`, attempt: 1, revision, phase });
function fixture(options: MemoryBusOptions = {}) {
  const bus = new MemoryBus(options), rows = new Map<string, SelfEditDiscoveryHint>(), changed: SelfEditDiscoveryHint[] = [], failures: Error[] = [], pages: (string | null)[] = [];
  const put = async (value: SelfEditDiscoveryHint) => { rows.set(value.jobId, value); await bus.publish({ type: EventType.SelfEditJobChanged, subject: value.jobId, source: "host", data: { ...value } }); };
  const ports: SelfEditDriverDiscoveryPorts = {
    async scan({ afterJobId, limit }) {
      pages.push(afterJobId); const cursor = await bus.head();
      const page = [...rows.values()].sort((a, b) => a.jobId < b.jobId ? -1 : 1).filter(row => afterJobId === null || row.jobId > afterJobId).slice(0, limit);
      return { cursor, jobs: page, complete: page.length < limit, nextJobId: page.length === limit ? page.at(-1)!.jobId : null };
    },
    async *subscribe({ after, signal }) {
      for await (const event of bus.subscribe([EventType.SelfEditJobChanged], { after, signal })) {
        if (isBusGap(event)) yield event;
        else yield { cursor: event.seq, job: selfEditDiscoveryHintSchema.parse(event.data) };
      }
    },
    changed: value => { changed.push(value); }, failed: error => { failures.push(error); },
  };
  const start = async (over: Partial<SelfEditDriverDiscoveryPorts> = {}) => { const owner = await discoverSelfEditJobs({ ...ports, ...over }); observations.add(owner); return owner; };
  return { bus, rows, put, ports, changed, failures, pages, start };
}

test("startup insertion after captured page and before subscribe is replayed", async () => {
  const f = fixture(); f.rows.set("old", hint("old"));
  const owner = await f.start({ async *subscribe(input) { await f.put(hint("new")); yield* f.ports.subscribe(input); } });
  await until(() => f.changed.some(value => value.jobId === "new"));
  expect(new Set(f.changed.map(value => value.jobId))).toEqual(new Set(["old", "new"]));
  expect(owner.cursor).toBe(1); expect(owner.state).toBe(S.Live);
});

test("empty filtered page retains the raw cursor and replay covers insertion behind it", async () => {
  const f = fixture();
  await f.start({ async scan({ afterJobId }) {
    f.pages.push(afterJobId);
    if (afterJobId === null) return { jobs: [], cursor: 0, nextJobId: "raw-mid", complete: false };
    await f.put(hint("before-cursor"));
    return { jobs: [hint("tail")], cursor: await f.bus.head(), nextJobId: null, complete: true };
  } });
  await until(() => f.changed.length === 2);
  expect(f.pages).toEqual([null, "raw-mid"]);
  expect(f.changed.map(value => value.jobId).sort()).toEqual(["before-cursor", "tail"]);
});

test("concurrent phase change is an invalidation and never grants the stale requested effect", async () => {
  const f = fixture(), effects: string[] = []; f.rows.set("job", hint("job"));
  await f.start({ async *subscribe(input) { await f.put(hint("job", 1, P.Cancelled)); yield* f.ports.subscribe(input); },
    changed: value => { f.changed.push(value); if (f.rows.get(value.jobId)?.phase === P.Requested) effects.push(value.jobId); } });
  await until(() => f.changed.at(-1)?.phase === P.Cancelled);
  expect(effects).toEqual([]);
});

test("duplicate delivery and stale revision hints cannot reschedule a delivered revision", async () => {
  const f = fixture({ faults: { duplicate: () => true } }); f.rows.set("job", hint("job")); const owner = await f.start();
  await f.put(hint("job", 1, P.Editing));
  await f.bus.publish({ type: EventType.SelfEditJobChanged, subject: "job", source: "host", data: { ...hint("job") } });
  await until(() => owner.cursor === 2);
  expect(f.changed.map(value => value.revision)).toEqual([0, 1]);
});

test.each(["startup", "live"] as const)("%s retention gap rescans metadata through the existing bus", async mode => {
  const f = fixture({ retention: { maxEvents: 1 } });
  const insert = () => Promise.all([f.put(hint("a")), f.put(hint("b")), f.put(hint("c"))]);
  const owner = await f.start(mode === "startup" ? { async *subscribe(input) { await insert(); yield* f.ports.subscribe(input); } } : {});
  if (mode === "live") await insert();
  await until(() => f.changed.length === 3 && owner.state === S.Live);
  expect(f.pages.length).toBeGreaterThanOrEqual(2);
  expect(f.changed.map(value => value.jobId).sort()).toEqual(["a", "b", "c"]);
  expect(f.failures).toEqual([]);
});

test.each(["unavailable_role", "cursor_cycle", "page_bound", "unknown_payload", "ended_stream"])("startup %s fails without releasing buffered hints", async kind => {
  const f = fixture(); let page = 0;
  const scan: SelfEditDriverDiscoveryPorts["scan"] = async () => {
    if (kind === "unavailable_role") throw new Error("private_role_diagnostic_canary");
    if (kind === "unknown_payload") return { jobs: [hint("job")], cursor: 0, nextJobId: null, complete: true, configuration: "private_canary" };
    return { jobs: page++ === 0 ? [hint("job")] : [], cursor: 0, complete: false, nextJobId: kind === "page_bound" ? `page-${page}` : "same" };
  };
  await expect(f.start(kind === "ended_stream" ? { async *subscribe() { return; }, scan: async () => ({ jobs: [hint("job")], cursor: 0, nextJobId: "next", complete: false }) } : { scan })).rejects.toThrow();
  expect(f.changed).toEqual([]); expect(f.failures).toHaveLength(1);
  expect(f.failures[0]!.message).not.toContain("canary");
  if (kind === "page_bound") expect(page).toBe(100);
});

test("same revision with contradictory phase fails and aborts the live projection", async () => {
  const f = fixture(); f.rows.set("job", hint("job")); const owner = await f.start();
  await f.put(hint("job", 0, P.Editing));
  await until(() => owner.state === S.Failed);
  expect(f.changed).toEqual([hint("job")]); expect(f.failures[0]!.message).toBe("driver_discovery_hint_conflict");
});

test("disposal aborts its bus subscription and stays silent after later commits", async () => {
  const f = fixture(), owner = await f.start(); await owner.close();
  await f.put(hint("after-close"));
  expect(owner.state).toBe(S.Closed); expect(f.changed).toEqual([]); expect(f.failures).toEqual([]);
});

test("gap rescan refuses a bus cursor older than the gap it must reconcile", async () => {
  const f = fixture({ retention: { maxEvents: 1 } }); let scans = 0;
  const owner = await f.start({ async scan(input) {
    const page = selfEditDiscoveryPageSchema.parse(await f.ports.scan(input));
    return scans++ === 0 ? page : { ...page, cursor: 0 };
  } });
  await Promise.all([f.put(hint("a")), f.put(hint("b")), f.put(hint("c"))]);
  await until(() => owner.state === S.Failed);
  expect(f.changed).toEqual([]); expect(f.failures[0]!.message).toBe("driver_discovery_cursor_invalid");
});

test("timed-out close remains failed until a fresh acknowledgement after actual iterator settlement", async () => {
  const f = fixture(); let release!: () => void, finished = false;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const owner = await f.start({ async *subscribe() { try { await blocked; } finally { finished = true; } } });
  try {
    const receipt = owner.close(); await expect(receipt).rejects.toThrow("driver_discovery_close_unconfirmed");
    expect(owner.state).toBe(S.Failed); expect(owner.close()).toBe(receipt);
  } finally { release(); await until(() => finished); }
  await owner.close(); expect(owner.state).toBe(S.Closed);
}, 10000);

test("late scan completion after startup abort cannot create a new subscription", async () => {
  const f = fixture(), signal = new AbortController(); let release!: () => void, subscribed = 0;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const starting = f.start({ signal: signal.signal,
    async scan() { await delayed; return { jobs: [hint("job")], cursor: 0, complete: true, nextJobId: null }; },
    async *subscribe() { subscribed++; },
  });
  signal.abort(); release();
  await expect(starting).rejects.toThrow("driver_discovery_unavailable");
  expect(subscribed).toBe(0); expect(f.changed).toEqual([]);
});

test("normal abort settles once before duplicate close reports Closed", async () => {
  const f = fixture(), owner = await f.start(), first = owner.close(), duplicate = owner.close();
  expect(first).toBe(duplicate); expect(owner.state).toBe(S.Closing);
  await first; expect(owner.state).toBe(S.Closed); expect(f.failures).toEqual([]);
});

test.each(["finally_explicit", "finally_signal", "return_explicit", "return_signal"])("iterator %s cleanup rejection never acknowledges closure", async mode => {
  const f = fixture(), external = new AbortController(), unhandled: unknown[] = []; let cleaned = false;
  const onUnhandled = (error: unknown) => { unhandled.push(error); }; process.on("unhandledRejection", onUnhandled);
  const owner = await f.start({ signal: external.signal, subscribe({ signal }) {
    if (mode.startsWith("finally")) return (async function* () {
      try { await abortableSleep(10000, signal); }
      finally { cleaned = true; throw new Error("private_iterator_cleanup_canary"); }
    })();
    return { [Symbol.asyncIterator]() { return {
      async next() { await abortableSleep(10000, signal); return { done: false as const, value: null }; },
      async return(): Promise<IteratorResult<unknown>> { cleaned = true; throw new Error("private_iterator_return_canary"); },
    }; } };
  } });
  try {
    if (mode.endsWith("signal")) external.abort();
    const closing = owner.close(); expect(owner.close()).toBe(closing);
    await expect(closing).rejects.toThrow("driver_discovery_close_unconfirmed");
    expect(cleaned).toBe(true); expect(owner.state).toBe(S.Failed); expect(f.changed).toEqual([]);
    expect(f.failures).toHaveLength(1); expect(f.failures[0]!.message).not.toContain("canary");
    await Bun.sleep(0); expect(unhandled).toEqual([]);
  } finally { observations.delete(owner); process.off("unhandledRejection", onUnhandled); }
});

test("Driver reconciliation consumes real committed job facts and never a rolled-back request", async () => {
  const store = await openTestStore(), reader = await store.another(), writer = await store.storage.unitOfWork();
  const bus = await createStoredBus(reader, { pollMs: 20 }); let owner: SelfEditDriverDiscovery | undefined;
  try {
    const { session } = await seedSession(writer); await writer.commit();
    const caller = AiCallerSchema.parse({ id: "ann" }), service = new SelfEditJobsService({ tenant: "default", uow: writer, access: new OwnerOnly("default") });
    const request = (requestId: string) => ({ requestId, sessionId: session.id,
      target: { repoIdentity: "private-repo", baseCheckout: "/private/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "fixture", deployedBuildId: "old" },
      authorization: { executionMode: "trusted_same_user" as const, worktree: true as const, envCopy: false, localMerge: true, restart: true,
        commands: [{ purpose: "gate" as const, argv: ["bun", "test"], timeoutMs: 1000 }] }, deadline: "2099-01-01T00:00:00.000Z" });
    const changed: SelfEditDiscoveryHint[] = [];
    owner = await discoverSelfEditJobs({
      async scan({ afterJobId, limit }) {
        const cursor = await bus.head(); await using unit = await reader.unitOfWork();
        const raw = await unit.selfEditJobs.page("default", afterJobId, limit); await unit.commit();
        return { cursor, jobs: raw.filter(job => job.target.deploymentId === "fixture").map(selfEditDiscoveryHintOf), complete: raw.length < limit, nextJobId: raw.length === limit ? raw.at(-1)!.jobId : null };
      },
      async *subscribe({ after, signal }) {
        for await (const event of bus.subscribe([EventType.SelfEditJobChanged], { after, signal })) {
          if (isBusGap(event)) { yield event; continue; }
          await using unit = await reader.unitOfWork(); const job = await unit.selfEditJobs.get("default", event.subject!); await unit.commit();
          if (job?.target.deploymentId === "fixture") yield { cursor: event.seq, job: selfEditDiscoveryHintOf(job) };
        }
      },
      changed: value => { changed.push(value); }, failed: error => { throw error; },
    });
    const rolledBack = await service.create(caller, request("rolled-back")); await writer.rollback();
    const committed = await service.create(caller, request("committed")); await writer.commit();
    await until(() => changed.some(value => value.jobId === committed.jobId));
    expect(changed).toEqual([selfEditDiscoveryHintOf(committed)]);
    expect(JSON.stringify(changed)).not.toContain(rolledBack.jobId); expect(JSON.stringify(changed)).not.toContain("private-repo");
  } finally { await owner?.close(); await bus.close(); await writer.rollback(); await store.close(); }
});
