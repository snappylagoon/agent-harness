import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind, configureHostLog, flushHostLog, resetHostLogForTests } from "@agent-harness/core/HostLog";
import { LeaseHeldAcrossExternalError, assertLeaseFree, setStrictExternalLease } from "@agent-harness/core/LeaseGuard";
import { leaseSafe } from "@agent-harness/storage/orm/mikro/LeaseSafe";
import { ConnectionTransactions, MikroUnit, runDetached, setStrictNestedLease } from "@agent-harness/storage/orm/mikro/Unit";

const dirs: string[] = [];
afterEach(() => {
  setStrictExternalLease(false);
  setStrictNestedLease(false);
  resetHostLogForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const noop = async (): Promise<void> => undefined;
const flow = <T>(work: () => Promise<T>): Promise<T> => runDetached(work);

function unitOn(connection: ConnectionTransactions, label: string, calls: string[] = []): MikroUnit {
  const em = { begin: async () => { calls.push("begin"); }, commit: async () => { calls.push("commit"); }, rollback: async () => { calls.push("rollback"); }, clear() {} } as unknown as ConstructorParameters<typeof MikroUnit>[0];
  const unit = new MikroUnit(em, undefined, "sqlite", null, null, connection);
  unit.label = label;
  return unit;
}

describe("unit.outside", () => {
  test("frees the lease while fn runs, so a second unit gets it", async () => {
    const connection = new ConnectionTransactions({ strict: true });
    const outer = unitOn(connection, "outer");
    let heldDuring: string | null = "unset";
    await flow(async () => {
      await outer.use(noop);
      expect(outer.holdsLease()).toBe(true);
      await outer.outside(async () => {
        await flow(async () => { const other = unitOn(connection, "other"); await other.use(noop); heldDuring = connection.current?.label ?? null; await other.commit(); });
      });
    });
    expect(heldDuring).toBe("other");
    expect(outer.holdsLease()).toBe(false);
  });

  test("the unit begins again at its next statement with a fresh flow token", async () => {
    const calls: string[] = [];
    const connection = new ConnectionTransactions({ strict: true });
    const unit = unitOn(connection, "outer", calls);
    await flow(async () => {
      await unit.use(noop);
      await unit.outside(noop);
      await unit.use(noop);
      expect(unit.holdsLease()).toBe(true);
      await unit.commit();
    });
    expect(calls).toEqual(["begin", "commit", "begin", "commit"]);
  });

  test("a nested unit opened inside fn passes the strict nested lease guard", async () => {
    setStrictNestedLease(true);
    const connection = new ConnectionTransactions({ strict: true });
    const outer = unitOn(connection, "outer");
    await flow(async () => {
      await outer.use(noop);
      await outer.outside(async () => { const inner = unitOn(connection, "inner"); await inner.use(noop); await inner.commit(); });
      await outer.commit();
    });
  });

  test("leaseSafe runs the wrapped function through outside", async () => {
    const seen: string[] = [];
    const unit = { outside: async <T,>(fn: () => Promise<T>): Promise<T> => { seen.push("outside"); return await fn(); } };
    const wrapped = leaseSafe(unit, async (a: number, b: number) => { seen.push("fn"); return a + b; });
    expect(await wrapped(2, 3)).toBe(5);
    expect(seen).toEqual(["outside", "fn"]);
  });
});

describe("assertLeaseFree", () => {
  const withLease = async (work: () => void): Promise<void> => {
    const unit = unitOn(new ConnectionTransactions({ strict: true }), "holder.unit");
    await flow(async () => { await unit.use(noop); try { work(); } finally { await unit.commit(); } });
  };

  test("strict mode with the lease held throws, naming holder and what", async () => {
    setStrictExternalLease(true);
    let caught: unknown = null;
    await withLease(() => { try { assertLeaseFree("git status"); } catch (error) { caught = error; } });
    expect(caught).toBeInstanceOf(LeaseHeldAcrossExternalError);
    expect(caught).toMatchObject({ holder: "holder.unit", what: "git status", code: HostLogKind.LeaseAcrossExternal });
  });

  test("normal mode with the lease held logs a warn and goes on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lease-out-"));
    dirs.push(dir);
    configureHostLog({ dir, flushMs: 1 });
    await withLease(() => assertLeaseFree("git status"));
    flushHostLog();
    const lines = readFileSync(join(dir, "host.log"), "utf8").trim().split("\n").map((text) => JSON.parse(text) as Record<string, unknown>);
    const line = lines.find((one) => one["kind"] === HostLogKind.LeaseAcrossExternal);
    expect(line).toMatchObject({ level: "warn", holder: "holder.unit", what: "git status" });
    expect(typeof line?.["stack"]).toBe("string");
  });

  test.each([{ strict: true }, { strict: false }])("no lease held passes (strict $strict)", async ({ strict }) => {
    setStrictExternalLease(strict);
    await flow(async () => assertLeaseFree("git status"));
  });
});

test("a contended connection yields to timers between transactions and skips aborted waiters", async () => {
  const connection = new ConnectionTransactions();
  const release = await connection.acquire();
  const stop = new AbortController();
  const first = connection.acquire(stop.signal).then(unlock => { unlock(); return "granted"; }, () => "canceled");
  const second = connection.acquire();
  await Bun.sleep(20);
  setTimeout(() => stop.abort(), 0);
  release();
  (await second)();
  expect(await first).toBe("canceled");
});
