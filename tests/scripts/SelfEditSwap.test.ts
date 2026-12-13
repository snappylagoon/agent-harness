import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { describe, expect, test } from "bun:test";

import { parseSwapArgs } from "../../scripts/SelfEditSwap";
import { recoverSwap, swap, SwapPhase } from "../../scripts/selfedit/Swap";
import type { DrainResult, Endpoint, ProcHandle, SwapJournal, SwapOptions, SwapPorts } from "../../scripts/selfedit/Swap";

const OLD_PROGRAM = "/shipped/api";
const NEW_PROGRAM = `/data/binaries/${HARNESS_NAME}-api-bbbbbbb`;
const JOURNAL = "/data/swap.journal.json";
const POINTER = "/data/sidecar-active.json";
const DB = "/data/db.sqlite";

type Spec = { build: string; health: "ok" | "never"; rpcOk: boolean; listens: boolean; onStart?: () => void };
type Engine = { url: string; program: string; spec: Spec; up: boolean; draining: boolean; worker: string; exit: () => void };

/** A fake machine: clock, files, git, engines, a bus sequence and a turn store. Nothing real is touched. */
class World {
  now = 0;
  files = new Map<string, string>();
  tags: { name: string; sha: string }[] = [];
  log: string[] = [];
  engines: Engine[] = [];
  spawns: { program: string; env: Record<string, string> }[] = [];
  published: { endpoint: Endpoint; program: string }[] = [];
  notes: { level: string; outcome: string; message: string }[] = [];
  seq = 5;
  turns = [{ id: 1, status: "running" }];
  check = { exitCode: 0, stdout: `${JSON.stringify({ event: "preflight", old_build_tolerates: true, downgrade_refused: false })}\n` };
  oldStop: "stdin" | "shutdown" | "kill" = "stdin";
  drainResult: DrainResult = { timed_out: false, errors: [], turns_cancelled: 1, turns_waiting: 0 };
  specs: Record<string, Spec> = {
    [OLD_PROGRAM]: { build: "aaaaaaa", health: "ok", rpcOk: true, listens: true },
    [NEW_PROGRAM]: { build: "bbbbbbb", health: "ok", rpcOk: true, listens: true, onStart: () => this.files.set(DB, "db-migrated") },
  };
  private count = 0;

  constructor() {
    this.files.set(DB, "db-old");
    this.files.set(`${DB}-wal`, "wal-old");
    this.files.set("/build/api-new", "binary-new");
    this.files.set(OLD_PROGRAM, "binary-old");
  }

  engine(url: string): Engine | undefined {
    return this.engines.find((e) => e.url === url);
  }
  upEngines(): Engine[] {
    return this.engines.filter((e) => e.up);
  }

  start(program: string, url: string, worker: string): { engine: Engine; handle: ProcHandle } {
    let exit: (code: number) => void = () => undefined;
    const exited = new Promise<number>((resolve) => (exit = resolve));
    const engine: Engine = { url, program, spec: this.specs[program] as Spec, up: true, draining: false, worker, exit: () => exit(0) };
    this.engines.push(engine);
    const handle: ProcHandle = {
      pid: 100 + this.engines.length,
      exited,
      stdinClose: () => {
        this.log.push("stdin_close");
        if (url !== "http://old" || this.oldStop === "stdin") this.stop(engine);
      },
      kill: () => {
        this.log.push("kill");
        this.stop(engine);
      },
      listening: async () => (engine.spec.listens ? url : null),
    };
    return { engine, handle };
  }
  stop(engine: Engine): void {
    engine.up = false;
    engine.exit();
  }

  ports(): SwapPorts {
    return {
      process: {
        spawn: (program, _args, env) => {
          const url = `http://e${++this.count}`;
          this.spawns.push({ program, env });
          this.specs[program]?.onStart?.();
          return this.start(program, url, `w-${this.count}`).handle;
        },
        run: async () => this.check,
      },
      clock: { now: () => this.now, sleep: async (ms) => void (this.now += ms) },
      fs: {
        copy: (from, to) => {
          const text = this.files.get(from);
          if (text === undefined) throw new Error(`ENOENT ${from}`);
          this.files.set(to, text);
        },
        exists: (path) => this.files.has(path),
        readText: (path) => this.files.get(path) ?? null,
        writeText: (path, text) => void this.files.set(path, text),
        remove: (path) => void this.files.delete(path),
      },
      git: {
        tag: (name, sha) => void this.tags.push({ name, sha }),
        listTags: (prefix) => this.tags.map((t) => t.name).filter((n) => n.startsWith(prefix)),
        currentSha: () => "aaaaaaa",
      },
      http: {
        healthz: async (ep) => {
          const e = this.engine(ep.url);
          if (!e?.up) return { status: "unreachable" };
          return e.spec.health === "never" ? { status: "starting" } : { status: "ok", build_id: e.spec.build };
        },
        rpc: async (ep, method, params) => {
          const e = this.engine(ep.url);
          if (!e?.up || !e.spec.rpcOk) throw new Error("rpc refused");
          if (method === "events.subscribe") {
            const after = Number(params.after);
            return { events: Array.from({ length: Math.max(0, this.seq - after) }, (_, i) => after + 1 + i), next: this.seq + 1 };
          }
          return { worker_id: e.worker };
        },
        drain: async (ep, params) => {
          this.log.push("drain");
          expect(params.restart).toBe(true);
          this.seq += 1;
          (this.engine(ep.url) as Engine).draining = true;
          for (const t of this.turns) t.status = "cancelled";
          return this.drainResult;
        },
        shutdown: async (ep) => {
          this.log.push("shutdown");
          const e = this.engine(ep.url);
          if (e && !(e.url === "http://old" && this.oldStop === "kill")) this.stop(e);
        },
      },
      notify: { notify: async (n) => void this.notes.push(n) },
      publish: { publishEndpoint: async (endpoint, program) => void this.published.push({ endpoint, program }) },
      newToken: () => `tok${this.count + 1}`,
    };
  }
}

function setup(): { world: World; ports: SwapPorts; opts: SwapOptions } {
  const world = new World();
  const old = world.start(OLD_PROGRAM, "http://old", "w-old");
  const opts: SwapOptions = {
    newBinary: "/build/api-new",
    newSha: "bbbbbbb",
    dataDir: "/data",
    journalPath: JOURNAL,
    dbPath: DB,
    backupDir: "/backup",
    oldProgram: OLD_PROGRAM,
    oldEndpoint: { url: "http://old", token: "old-token" },
    oldProcess: old.handle,
    timing: { healthMs: 3_000, pollMs: 500 },
  };
  return { world, ports: world.ports(), opts };
}

const journalPhase = (world: World): string => (JSON.parse(world.files.get(JOURNAL) as string) as SwapJournal).phase;

describe("swap: promotion", () => {
  test("an idle session: tagged, backed up, published, and the event cursor continues", async () => {
    const { world, ports, opts } = setup();
    world.turns = [];
    const lastSeen = world.seq;
    const result = await swap(opts, ports);

    expect(result).toMatchObject({ outcome: "promoted", tag: "pre-promote-1", oldSha: "aaaaaaa", newSha: "bbbbbbb", restoreDb: false });
    expect(world.tags).toEqual([{ name: "pre-promote-1", sha: "aaaaaaa" }]);
    expect(world.files.get("/backup/db.sqlite")).toBe("db-old");
    expect(world.files.get("/backup/db.sqlite-wal")).toBe("wal-old");
    expect(world.spawns).toEqual([{ program: NEW_PROGRAM, env: { AGENT_HARNESS_LAUNCH_TOKEN: "tok1", AGENT_HARNESS_PREVIOUS_WORKER: "w-old" } }]);
    expect(JSON.parse(world.files.get(POINTER) as string)).toEqual({ path: NEW_PROGRAM, prev: null });
    expect(world.published).toEqual([{ endpoint: { url: "http://e1", token: "tok1" }, program: NEW_PROGRAM }]);
    expect(journalPhase(world)).toBe(SwapPhase.Done);
    expect(world.upEngines().map((e) => e.url)).toEqual(["http://e1"]);
    // the new engine's events.subscribe after the last seq seen before the swap returns the host.restarting event and then the next one
    const sub = await ports.http.rpc(result.endpoint as Endpoint, "events.subscribe", { after: lastSeen });
    expect(sub).toEqual({ events: [lastSeen + 1], next: lastSeen + 2 });
  });

  test("an existing pointer: the old binary is kept as .prev and the number counts on", async () => {
    const { world, ports, opts } = setup();
    world.tags.push({ name: "pre-promote-3", sha: "x" });
    const oldVersioned = `/data/binaries/${HARNESS_NAME}-api-aaaaaaa`;
    world.files.set(oldVersioned, "binary-old");
    world.files.set(POINTER, JSON.stringify({ path: oldVersioned, prev: null }));
    world.specs[oldVersioned] = world.specs[OLD_PROGRAM] as Spec;
    const result = await swap(opts, ports);
    expect(result.tag).toBe("pre-promote-4");
    expect(world.files.get(`${oldVersioned}.prev`)).toBe("binary-old");
    expect(JSON.parse(world.files.get(POINTER) as string)).toEqual({ path: NEW_PROGRAM, prev: `${oldVersioned}.prev` });
  });

  const drainCases: { name: string; drain: DrainResult; notes: string[] }[] = [
    { name: "drained", drain: { timed_out: false, errors: [], turns_cancelled: 1, turns_waiting: 0 }, notes: [] as string[] },
    { name: "timed out with errors", drain: { timed_out: true, errors: ["turn 1 did not cancel"], turns_cancelled: 0, turns_waiting: 1 }, notes: ["drain timed out", "drain error: turn 1 did not cancel"] },
  ];
  test.each(drainCases)("a running turn, drain $name: no row is left running and the swap goes on", async ({ drain, notes }) => {
    const { world, ports, opts } = setup();
    world.drainResult = drain;
    const result = await swap(opts, ports);
    expect(result.outcome).toBe("promoted");
    expect(result.drain).toEqual(drain);
    expect(result.notes).toEqual(notes);
    expect(world.turns.filter((t) => t.status === "running")).toEqual([]);
  });

  test("the preflight cannot run: nothing is drained or changed", async () => {
    const { world, ports, opts } = setup();
    world.check = { exitCode: 1, stdout: "boom\n" };
    const result = await swap(opts, ports);
    expect(result).toMatchObject({ outcome: "failed", reason: "preflight_unavailable" });
    expect(world.log).not.toContain("drain");
    expect(world.upEngines().map((e) => e.url)).toEqual(["http://old"]);
    expect(world.notes.map((n) => n.outcome)).toEqual(["failed"]);
  });
});

describe("swap: rollback", () => {
  test.each([
    { name: "never healthy", reason: "health_timeout", patch: { health: "never" as const } },
    { name: "build id mismatch", reason: "build_id_mismatch", patch: { build: "ccccccc" } },
    { name: "failed first rpc", reason: "first_rpc_failed", patch: { rpcOk: false } },
    { name: "no listening line", reason: "start_failed", patch: { listens: false } },
  ])("$name: the old binary runs again, the user is told, the database stays", async ({ reason, patch }) => {
    const { world, ports, opts } = setup();
    Object.assign(world.specs[NEW_PROGRAM] as Spec, patch);
    const result = await swap(opts, ports);

    expect(result).toMatchObject({ outcome: "rolled_back", reason, restoreDb: false });
    expect(world.spawns.map((s) => s.program)).toEqual([NEW_PROGRAM, OLD_PROGRAM]);
    expect(world.upEngines().map((e) => e.program)).toEqual([OLD_PROGRAM]);
    expect(world.published).toEqual([{ endpoint: result.endpoint as Endpoint, program: OLD_PROGRAM }]);
    expect(world.files.has(POINTER)).toBe(false);
    expect(world.files.get(DB)).toBe("db-migrated");
    expect(world.notes).toHaveLength(1);
    expect(world.notes[0]).toMatchObject({ outcome: "rolled_back" });
    expect(world.notes[0]?.message).toContain(reason);
    expect(journalPhase(world)).toBe(SwapPhase.RolledBack);
  });

  test.each([
    { name: "tolerated", check: { exitCode: 0, stdout: `${JSON.stringify({ event: "preflight", old_build_tolerates: true, downgrade_refused: false })}\n` }, restored: false },
    { name: "exit 3", check: { exitCode: 3, stdout: `${JSON.stringify({ event: "preflight", old_build_tolerates: false, downgrade_refused: false })}\n` }, restored: true },
    { name: "downgrade refused", check: { exitCode: 0, stdout: `${JSON.stringify({ event: "preflight", old_build_tolerates: true, downgrade_refused: true })}\n` }, restored: true },
  ])("preflight $name: the database copy is restored only when flagged", async ({ check, restored }) => {
    const { world, ports, opts } = setup();
    world.check = check;
    (world.specs[NEW_PROGRAM] as Spec).rpcOk = false;
    const result = await swap(opts, ports);
    expect(result.outcome).toBe("rolled_back");
    expect(world.files.get(DB)).toBe(restored ? "db-old" : "db-migrated");
    expect(world.files.has(`${DB}-wal`)).toBe(true);
  });

  test("a versioned old binary: the pointer goes back to the kept .prev", async () => {
    const { world, ports, opts } = setup();
    const oldVersioned = `/data/binaries/${HARNESS_NAME}-api-aaaaaaa`;
    world.files.set(oldVersioned, "binary-old");
    world.files.set(POINTER, JSON.stringify({ path: oldVersioned, prev: null }));
    world.specs[oldVersioned] = world.specs[OLD_PROGRAM] as Spec;
    world.specs[`${oldVersioned}.prev`] = world.specs[OLD_PROGRAM] as Spec;
    (world.specs[NEW_PROGRAM] as Spec).health = "never";
    const result = await swap(opts, ports);
    expect(result.outcome).toBe("rolled_back");
    expect(world.spawns.at(-1)?.program).toBe(`${oldVersioned}.prev`);
    expect(JSON.parse(world.files.get(POINTER) as string)).toEqual({ path: `${oldVersioned}.prev`, prev: NEW_PROGRAM });
  });

  test("the old binary does not come back either: failed, with a loud notification", async () => {
    const { world, ports, opts } = setup();
    (world.specs[NEW_PROGRAM] as Spec).rpcOk = false;
    (world.specs[OLD_PROGRAM] as Spec).listens = false;
    const result = await swap(opts, ports);
    expect(result.outcome).toBe("failed");
    expect(result.reason).toContain("rollback failed");
    expect(world.published).toEqual([]);
    expect(world.notes).toHaveLength(1);
    expect(world.notes[0]).toMatchObject({ level: "error", outcome: "failed" });
  });
});

describe("swap: stopping the old engine", () => {
  const stopCases: { oldStop: "stdin" | "shutdown" | "kill"; order: string[] }[] = [
    { oldStop: "stdin", order: ["stdin_close"] },
    { oldStop: "shutdown", order: ["stdin_close", "shutdown"] },
    { oldStop: "kill", order: ["stdin_close", "shutdown", "kill"] },
  ];
  test.each(stopCases)("an engine that stops at $oldStop: $order", async ({ oldStop, order }) => {
    const { world, ports, opts } = setup();
    world.oldStop = oldStop;
    const result = await swap(opts, ports);
    expect(result.outcome).toBe("promoted");
    expect(world.log.filter((l) => ["stdin_close", "shutdown", "kill"].includes(l))).toEqual(order);
    expect(world.engine("http://old")?.up).toBe(false);
  });
});

describe("recoverSwap", () => {
  /** A journal as a crashed supervisor left it, with the machine in the state that phase implies. */
  function crashedAt(phase: SwapPhase, restoreDb = false): { world: World; ports: SwapPorts } {
    const { world, ports, opts } = setup();
    const { oldProcess: _drop, ...plain } = opts;
    const afterStop = [SwapPhase.StopOld, SwapPhase.PlaceBinary, SwapPhase.StartNew, SwapPhase.Health, SwapPhase.Publish].includes(phase as never);
    const newUp = [SwapPhase.Health, SwapPhase.Publish].includes(phase as never);
    const state = {
      oldSha: "aaaaaaa",
      oldBuildId: "aaaaaaa",
      tag: "pre-promote-1",
      restoreDb,
      oldWorkerId: "w-old",
      pointerBefore: null,
      newProgram: NEW_PROGRAM,
      newEndpoint: newUp ? { url: "http://e9", token: "t9" } : null,
      dbBackedUp: true,
      notes: [],
      drain: null,
    };
    world.files.set("/backup/db.sqlite", "db-old");
    world.files.set(JOURNAL, JSON.stringify({ phase, opts: plain, state } satisfies SwapJournal));
    if (afterStop) world.stop(world.engine("http://old") as Engine);
    if (phase === SwapPhase.Drain) (world.engine("http://old") as Engine).draining = true;
    if (afterStop && phase !== SwapPhase.StopOld) world.files.set(DB, "db-migrated");
    if (afterStop && phase !== SwapPhase.StopOld) world.files.set(POINTER, JSON.stringify({ path: NEW_PROGRAM, prev: null }));
    if (newUp) world.start(NEW_PROGRAM, "http://e9", "w-new");
    return { world, ports };
  }

  test.each([
    { phase: SwapPhase.Tag, spawns: 0 },
    { phase: SwapPhase.Backup, spawns: 0 },
    { phase: SwapPhase.Preflight, spawns: 0 },
  ])("crash at $phase: only the journal is cleared, the old engine stays", async ({ phase, spawns }) => {
    const { world, ports } = crashedAt(phase);
    const result = await recoverSwap(JOURNAL, ports);
    expect(result).toMatchObject({ outcome: "rolled_back", reason: "recovered_before_drain" });
    expect(world.files.has(JOURNAL)).toBe(false);
    expect(world.spawns).toHaveLength(spawns);
    expect(world.upEngines().map((e) => e.url)).toEqual(["http://old"]);
  });

  test.each([
    { phase: SwapPhase.Drain, restoreDb: false },
    { phase: SwapPhase.StopOld, restoreDb: false },
    { phase: SwapPhase.PlaceBinary, restoreDb: false },
    { phase: SwapPhase.StartNew, restoreDb: true },
    { phase: SwapPhase.Health, restoreDb: true },
    { phase: SwapPhase.Publish, restoreDb: false },
  ])("crash at $phase (restoreDb $restoreDb): one old engine runs and is published, never both stopped", async ({ phase, restoreDb }) => {
    const { world, ports } = crashedAt(phase, restoreDb);
    const result = await recoverSwap(JOURNAL, ports);
    expect(result.outcome).toBe("rolled_back");
    const up = world.upEngines();
    expect(up.map((e) => e.program)).toEqual([OLD_PROGRAM]);
    expect(world.published).toEqual([{ endpoint: { url: up[0]?.url as string, token: "tok1" }, program: OLD_PROGRAM }]);
    expect(world.files.has(POINTER)).toBe(false);
    const migrated = phase !== SwapPhase.Drain && phase !== SwapPhase.StopOld;
    expect(world.files.get(DB)).toBe(migrated && !restoreDb ? "db-migrated" : "db-old");
    expect(journalPhase(world)).toBe(SwapPhase.RolledBack);
  });

  test.each([SwapPhase.Done, SwapPhase.RolledBack, SwapPhase.Failed])("a journal at %s needs nothing", async (phase) => {
    const { world, ports } = crashedAt(phase);
    expect(await recoverSwap(JOURNAL, ports)).toEqual({ outcome: "nothing_to_recover", phase });
    expect(world.spawns).toHaveLength(0);
  });

  test("no journal: nothing to recover", async () => {
    const { ports } = setup();
    expect(await recoverSwap(JOURNAL, ports)).toEqual({ outcome: "nothing_to_recover", phase: null });
  });
});

describe("the CLI flags", () => {
  test("a full swap command line", () => {
    const parsed = parseSwapArgs(["--new=/b/api", "--sha=abc1234", "--data-dir=/d", "--journal=/d/j.json", "--old-url=http://127.0.0.1:1", "--old-token=t", "--old-program=/s/api"]);
    expect(parsed).toMatchObject({ ok: true, args: { newBinary: "/b/api", sha: "abc1234", dataDir: "/d", journal: "/d/j.json", db: `/d/${HARNESS_NAME}.db`, recover: false } });
  });

  test.each([
    { argv: ["--sha=abc1234", "--data-dir=/d", "--journal=/j"], error: "--new" },
    { argv: ["--data-dir=/d"], error: "--journal" },
    { argv: ["--bogus=1"], error: "unknown argument" },
    { argv: ["--journal="], error: "empty" },
  ])("refuses $argv", ({ argv, error }) => {
    const parsed = parseSwapArgs(argv);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? "" : parsed.error).toContain(error);
  });

  test("--recover needs only the data dir and the journal", () => {
    expect(parseSwapArgs(["--recover", "--data-dir=/d", "--journal=/j"])).toMatchObject({ ok: true, args: { recover: true } });
  });
});
