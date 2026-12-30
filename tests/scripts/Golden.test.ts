import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import {
  createLogAppender,
  ExitCode,
  LiveHost,
  LIVE_ENV,
  acquireLock,
  ProcessRegistry,
  buildReport,
  classifyCaller,
  exitCodeOf,
  parseArgs,
  printStale,
  renderReport,
  runSchedule,
  selectSteps,
  ssoPreflight,
  staleOf,
  unallowed,
} from "../../scripts/Golden";
import type { ReportMeta, RunOutcome, SchedulerDeps, SchedulerHooks, SchedulerOptions, Step, StepResult } from "../../scripts/Golden";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 2));


type Fake = { deps: SchedulerDeps; lines: string[]; errors: string[]; fireHeartbeat: () => void; fireTimeouts: () => void; advance: (ms: number) => void; logs: string[] };

function fake(): Fake {
  let now = 1_000_000;
  const beats: (() => void)[] = [];
  const timeouts: (() => void)[] = [];
  const f: Fake = {
    lines: [],
    errors: [],
    logs: [],
    advance: (ms) => void (now += ms),
    fireHeartbeat: () => beats.forEach((b) => b()),
    fireTimeouts: () => timeouts.forEach((t) => t()),
    deps: {
      now: () => now,
      every: (fire) => {
        beats.push(fire);
        return () => undefined;
      },
      after: (fire) => {
        timeouts.push(fire);
        return () => undefined;
      },
      log: (line) => f.lines.push(line),
      error: (line) => f.errors.push(line),
      appendLog: (path, line) => f.logs.push(`${path}:${line}`),
    },
  };
  return f;
}

const OPTIONS: SchedulerOptions = { jobs: 2, liveJobs: 3, maxUsd: undefined, reportDir: "r" };

type Probe = { active: number; max: number; events: string[] };
const probe = (): Probe => ({ active: 0, max: 0, events: [] });

function step(id: string, lane: Step["lane"], p: Probe, over: Partial<Step> & { result?: StepResult; throws?: boolean } = {}): Step {
  return {
    id,
    tier: lane === "live" ? "live" : lane === "app" ? "app" : "fast",
    lane,
    command: `cmd ${id}`,
    timeoutMs: 60_000,
    alone: over.alone,
    costUsd: over.costUsd,
    run: async () => {
      p.events.push(`start:${id}`);
      p.max = Math.max(p.max, ++p.active);
      await tick();
      p.active--;
      p.events.push(`end:${id}`);
      if (over.throws) throw new Error("boom");
      return over.result ?? { status: "PASS" };
    },
  };
}

const statusOf = (o: RunOutcome, id: string) => o.records.find((r) => r.id === id)?.status;
const go = (steps: Step[], f: Fake, options: Partial<SchedulerOptions> = {}, hooks: SchedulerHooks = {}) => runSchedule(steps, { ...OPTIONS, ...options }, f.deps, hooks);


describe("parseArgs", () => {
  const rows: [string, string[], boolean][] = [
    ["defaults", [], true],
    ["tier live", ["--tier=live"], true],
    ["flags and numbers", ["--skip-ollama", "--skip-live", "--only=G01", "--report=out", "--jobs=4", "--live-jobs=2", "--max-usd=1.5"], true],
    ["unknown tier", ["--tier=slow"], false],
    ["zero jobs", ["--jobs=0"], false],
    ["not a number", ["--live-jobs=x"], false],
    ["bad budget", ["--max-usd=-1"], false],
    ["empty only", ["--only="], false],
    ["only list", ["--only=G01,G02"], true],
    ["from-diff, equals", ["--from-diff=main"], true],
    ["from-diff, separate value", ["--from-diff", "main"], true],
    ["from-diff without a ref", ["--from-diff"], false],
    ["from-diff with only", ["--from-diff=main", "--only=G01"], false],
    ["unknown flag", ["--nope"], false],
    ["calibrate, separate value", ["--tier=live", "--calibrate", "5"], true],
    ["calibrate, equals value, tier all", ["--calibrate=3"], true],
    ["calibrate with the fast tier", ["--tier=fast", "--calibrate=2"], false],
    ["calibrate with skip-live", ["--tier=live", "--skip-live", "--calibrate=2"], false],
    ["calibrate zero", ["--tier=live", "--calibrate=0"], false],
    ["calibrate without a value", ["--tier=live", "--calibrate"], false],
  ];
  test.each(rows)("%s", (_name, argv, ok) => {
    expect(parseArgs(argv).ok).toBe(ok);
  });

  test("calibrate lands in the args", () => {
    const parsed = parseArgs(["--tier=live", "--calibrate", "5"]);
    expect(parsed.ok && parsed.args.calibrate).toBe(5);
  });

  test("values land in the args", () => {
    const parsed = parseArgs(["--jobs=4", "--live-jobs=2", "--max-usd=1.5", "--skip-live", "--only=G01"]);
    expect(parsed).toEqual({ ok: true, args: { tier: "all", skipOllama: false, skipLive: true, only: ["G01"], fromDiff: undefined, report: "work/golden/report", jobs: 4, liveJobs: 2, maxUsd: 1.5, calibrate: undefined } });
  });
});

describe("parseArgs lists and diff", () => {
  test("a comma list and a diff base land in the args", () => {
    const only = parseArgs(["--only=G01, G02,"]);
    expect(only.ok && only.args.only).toEqual(["G01", "G02"]);
    const diff = parseArgs(["--from-diff", "feature/base"]);
    expect(diff.ok && diff.args.fromDiff).toBe("feature/base");
  });
});

describe("exitCodeOf", () => {
  const rec = (status: string) => ({ status }) as never;
  const rows: [string, Parameters<typeof exitCodeOf>[0], ReturnType<typeof exitCodeOf>][] = [
    ["pass", { records: [rec("PASS"), rec("SKIP")], budgetExceeded: false, precondition: undefined }, ExitCode.Pass],
    ["fail", { records: [rec("PASS"), rec("FAIL")], budgetExceeded: false, precondition: undefined }, ExitCode.Fail],
    ["precondition", { records: [rec("FAIL")], budgetExceeded: false, precondition: "sso_expired" }, ExitCode.Precondition],
    ["stale", { records: [rec("STALE"), rec("FAIL")], budgetExceeded: false, precondition: undefined }, ExitCode.Stale],
    ["budget", { records: [rec("PASS")], budgetExceeded: true, precondition: undefined }, ExitCode.Budget],
  ];
  test.each(rows)("%s", (_name, outcome, code) => {
    expect(exitCodeOf(outcome)).toBe(code);
  });
});

describe("exitCodeOf, advisory and precondition steps", () => {
  const rec = (status: string, advisory?: boolean) => ({ status, advisory }) as never;
  const none = { budgetExceeded: false, precondition: undefined };
  const rows: [string, Parameters<typeof exitCodeOf>[0]["records"], ReturnType<typeof exitCodeOf>][] = [
    ["an advisory failure is reported, not counted", [rec("PASS"), rec("FAIL", true)], ExitCode.Pass],
    ["an advisory stale step is not counted", [rec("STALE", true)], ExitCode.Pass],
    ["a counted failure still fails beside an advisory one", [rec("FAIL", true), rec("FAIL")], ExitCode.Fail],
    ["a step precondition is exit 2, not a failure", [rec("PRECONDITION"), rec("FAIL")], ExitCode.Precondition],
  ];
  test.each(rows)("%s", (_name, records, code) => {
    expect(exitCodeOf({ ...none, records })).toBe(code);
  });
});

describe("stale", () => {
  const rows: [number, number, boolean][] = [
    [0, 119_999, false],
    [0, 120_000, true],
  ];
  test.each(rows)("last growth %d, now %d -> %p", (last, now, expected) => {
    expect(staleOf(last, now)).toBe(expected);
  });

  test("prints the EvaluateDecisions text", () => {
    const out: string[] = [];
    printStale("unit", (l) => out.push(l));
    expect(out).toEqual(["STALE: unit"]);
  });
});

describe("unallowed", () => {
  test("a pattern or a substring allows a line", () => {
    expect(unallowed(["a busy db", "SQLITE_BUSY x", "panic here"], ["busy", /SQLITE_BUSY/])).toEqual(["panic here"]);
  });
});

describe("classifyCaller", () => {
  const rows: [string, { exitCode: number; stdout: string; stderr: string }, string | "ok"][] = [
    ["ok", { exitCode: 0, stdout: '{"Account":"123456789012"}', stderr: "" }, "ok"],
    ["expired sso", { exitCode: 255, stdout: "", stderr: "Error when retrieving token from sso: Token has expired and refresh failed" }, "sso_expired"],
    ["no credentials", { exitCode: 255, stdout: "", stderr: "Unable to locate credentials" }, "no_credentials"],
    ["access denied", { exitCode: 254, stdout: "", stderr: "An error occurred (AccessDenied)" }, "access_denied"],
    ["other failure", { exitCode: 1, stdout: "", stderr: "weird" }, "aws_failed"],
    ["exit 0 without account", { exitCode: 0, stdout: "{}", stderr: "" }, "unreadable_identity"],
  ];
  test.each(rows)("%s", (_name, out, expected) => {
    const got = classifyCaller(out);
    expect(got.ok ? "ok" : got.reason).toBe(expected);
    if (got.ok) expect(got.account).toBe("123456789012");
  });

  test("a missing aws tool is a precondition, not a throw", async () => {
    const got = await ssoPreflight(async () => {
      throw new Error("ENOENT");
    });
    expect(got.ok).toBe(false);
  });
});

describe("LiveHost", () => {
  test("skips when LIVE is unset", async () => {
    const got = await new LiveHost({}).run(async () => 1);
    expect(got.ran).toBe(false);
  });

  test("runs with the live environment when LIVE=1", async () => {
    const got = await new LiveHost({ LIVE: "1" }).run(async (env) => env);
    expect(got).toEqual({ ran: true, value: { ...LIVE_ENV } });
  });
});

describe("selectSteps and ProcessRegistry", () => {
  const p = probe();
  const all = [step("a", "static", p), step("b", "live", p), step("c", "app", p)];
  test("tier, only and skip-live narrow the list", () => {
    expect(selectSteps(all, { tier: "live", only: undefined, skipLive: false }).map((s) => s.id)).toEqual(["b"]);
    expect(selectSteps(all, { tier: "all", only: ["c"], skipLive: false }).map((s) => s.id)).toEqual(["c"]);
    expect(selectSteps(all, { tier: "all", only: undefined, skipLive: true }).map((s) => s.id)).toEqual(["a", "c"]);
  });

  test("--only also matches an id a step covers", () => {
    const multi = [{ ...step("G04a", "live", p), covers: ["G04a", "G04b"] }, step("G05", "live", p)];
    expect(selectSteps(multi, { tier: "all", only: ["G04b"], skipLive: false }).map((s) => s.id)).toEqual(["G04a"]);
  });

  test("--only takes a list and matches any listed id", () => {
    expect(selectSteps(all, { tier: "all", only: ["a", "c"], skipLive: false }).map((s) => s.id)).toEqual(["a", "c"]);
  });

  test("stopAll stops only registered pids", async () => {
    const registry = new ProcessRegistry();
    registry.add(11, "g01");
    const stopped: number[] = [];
    expect(await registry.stopAll((pid) => { stopped.push(pid); })).toBe(1);
    expect(stopped).toEqual([11]);
    expect(ProcessRegistry.nameOf("g01")).toBe(`${HARNESS_NAME}-golden-g01`);
  });
});


describe("lane scheduler", () => {
  test("--jobs limits the static lane", async () => {
    const p = probe();
    await go([1, 2, 3, 4, 5].map((n) => step(`s${n}`, "static", p)), fake(), { jobs: 2 });
    expect(p.max).toBe(2);
  });

  test("--live-jobs limits the live lane", async () => {
    const p = probe();
    await go([1, 2, 3, 4, 5].map((n) => step(`l${n}`, "live", p)), fake(), { liveJobs: 3 }, { preflight: async () => ({ ok: true, account: "1" }) });
    expect(p.max).toBe(3);
  });

  test("lanes run in order with the pre-flight between", async () => {
    const p = probe();
    const f = fake();
    const order = [step("app", "app", p), step("live", "live", p), step("full", "full", p), step("static", "static", p)];
    await go(order, f, {}, { preflight: async () => (p.events.push("preflight"), { ok: true, account: "1" }) });
    expect(p.events.filter((e) => !e.startsWith("end:"))).toEqual(["start:static", "start:full", "preflight", "start:live", "preflight", "start:app"]);
  });

  test("an alone live step overlaps nothing and runs after the parallel group", async () => {
    const p = probe();
    await go([step("x", "live", p, { alone: true }), step("a", "live", p), step("b", "live", p)], fake(), {}, { preflight: async () => ({ ok: true, account: "1" }) });
    expect(p.events.slice(-2)).toEqual(["start:x", "end:x"]);
    expect(p.events.indexOf("start:x")).toBeGreaterThan(p.events.indexOf("end:a"));
    expect(p.events.indexOf("start:x")).toBeGreaterThan(p.events.indexOf("end:b"));
  });

  test("the app lane runs last, one step at a time", async () => {
    const p = probe();
    await go([step("a1", "app", p, { alone: true }), step("a2", "app", p, { alone: true }), step("s", "static", p)], fake(), { jobs: 3 });
    expect(p.events.indexOf("start:a1")).toBeGreaterThan(p.events.indexOf("end:s"));
    expect(p.events.indexOf("start:a2")).toBeGreaterThan(p.events.indexOf("end:a1"));
  });

  test("one budget counter is shared by parallel live workers", async () => {
    const p = probe();
    const costly = { costUsd: () => 4 };
    const out = await go([step("a", "live", p, costly), step("b", "live", p, costly), step("c", "live", p, costly)], fake(), { liveJobs: 2, maxUsd: 3 }, { preflight: async () => ({ ok: true, account: "1" }) });
    expect(p.max).toBe(2);
    expect([statusOf(out, "a"), statusOf(out, "b"), out.records.find((r) => r.id === "c")?.reason]).toEqual(["PASS", "PASS", "budget"]);
    expect(out.usd).toBe(8);
  });

  test("two live-style steps at once keep their own log path and work dir", async () => {
    const f = fake();
    const seen = new Map<string, string>();
    const live = (id: string): Step => ({
      id,
      tier: "live",
      lane: "live",
      command: id,
      timeoutMs: 60_000,
      run: async (ctx) => {
        seen.set(id, ctx.logPath);
        ctx.log(`line of ${id}`);
        await tick();
        return { status: "PASS" };
      },
    });
    const p = probe();
    const both = [live("L1"), live("L2")].map((s) => ({ ...s, run: async (ctx: Parameters<Step["run"]>[0]) => (p.max = Math.max(p.max, ++p.active), await s.run(ctx).finally(() => p.active--)) }));
    await go(both, f, { liveJobs: 2 }, { preflight: async () => ({ ok: true, account: "1" }) });
    expect(p.max).toBe(2);
    expect(new Set(seen.values()).size).toBe(2);
    expect(f.logs.sort()).toEqual([`${join("r", "L1.log")}:line of L1`, `${join("r", "L2.log")}:line of L2`]);
  });

  test("the budget stops the tier and skips the rest", async () => {
    const p = probe();
    const costly = { costUsd: () => 2 };
    const out = await go([step("a", "static", p, costly), step("b", "static", p, costly), step("c", "static", p, costly)], fake(), { jobs: 1, maxUsd: 3 });
    expect(out.records.map((r) => `${r.id}:${r.status}:${r.reason ?? ""}`)).toEqual(["a:PASS:", "b:PASS:", "c:SKIP:budget"]);
    expect(out.budgetExceeded).toBe(true);
    expect(exitCodeOf(out)).toBe(ExitCode.Budget);
  });

  test("a failing or throwing step does not stop siblings or later lanes, and cleanup still runs", async () => {
    const p = probe();
    let cleaned = 0;
    const out = await go([step("bad", "static", p, { throws: true }), step("ok", "static", p), step("later", "full", p)], fake(), {}, { cleanup: () => void cleaned++ });
    expect([statusOf(out, "bad"), statusOf(out, "ok"), statusOf(out, "later")]).toEqual(["FAIL", "PASS", "PASS"]);
    expect(out.records.find((r) => r.id === "bad")?.reason).toBe("threw: boom");
    expect(cleaned).toBe(1);
  });

  test("a failed pre-flight skips the live steps and the exit is a precondition", async () => {
    const p = probe();
    const out = await go([step("l", "live", p), step("s", "static", p)], fake(), {}, { preflight: async () => ({ ok: false, reason: "sso_expired" }) });
    expect(out.records.find((r) => r.id === "l")?.reason).toBe("precondition: sso_expired");
    expect(exitCodeOf(out)).toBe(ExitCode.Precondition);
  });

  test("each step logs to <report>/<id>.log, one start line and one end line", async () => {
    const f = fake();
    const p = probe();
    const s = step("one", "static", p);
    const run = s.run;
    s.run = async (ctx) => (ctx.log("hello"), run(ctx));
    const out = await go([s], f);
    expect(f.logs).toEqual([`${join("r", "one.log")}:hello`]);
    expect(f.lines.filter((l) => l.startsWith("START one") || l.startsWith("END one"))).toHaveLength(2);
    expect(out.records[0]?.logPath).toBe(join("r", "one.log"));
  });

  describe("heartbeat and stale", () => {
    function blocked(id: string, lane: Step["lane"] = "static"): { step: Step; release: () => void } {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      return { release, step: { id, tier: "fast", lane, command: id, timeoutMs: 60_000, run: async (ctx) => (ctx.log(`line of ${id}`), await gate, { status: "PASS" }) } };
    }

    test("the heartbeat covers every running step with its last line", async () => {
      const f = fake();
      const a = blocked("a");
      const b = blocked("b");
      const done = go([a.step, b.step], f);
      await tick();
      f.advance(30_000);
      f.fireHeartbeat();
      a.release();
      b.release();
      await done;
      expect(f.lines.filter((l) => l.startsWith("HEARTBEAT"))).toEqual(["HEARTBEAT a 30s [tests 0 so far, 0 failed] last: line of a", "HEARTBEAT b 30s [tests 0 so far, 0 failed] last: line of b"]);
    });

    test("the heartbeat, START, END and FAIL-SO-FAR show the tests so far, of the expected total", async () => {
      const f = fake();
      const a = blocked("a");
      const lines = ["(pass) t1 [1ms]", "(fail) t2 [2ms]", "(pass) t3 [1ms]"];
      const s: Step = { ...a.step, run: async (ctx) => (lines.forEach(ctx.log), await a.step.run(ctx), { status: "FAIL", tests: { passed: 2, failed: 1, skipped: 0 } }) };
      const done = go([s], f, { expected: { a: 5 } });
      await tick();
      f.fireHeartbeat();
      a.release();
      await done;
      expect(f.lines).toEqual([
        "START a [static] a [steps 0/1] tests done 0 of ~5",
        "FAIL-SO-FAR a: t2",
        "HEARTBEAT a 0s [tests 3/~5, 1 failed] last: line of a",
        "END a FAIL 0.0s tests 2/1/0 [steps 1/1] tests done 3 of ~3",
      ]);
    });

    test.each([
      ["a known id", "G07", undefined, " Skill and tool picking"],
      ["several covered ids", "G03a", ["G03a", "G03b"], " Memory extraction; Memory recall"],
      ["an unknown id", "zzz", undefined, ""],
    ])("START, END and FAIL-SO-FAR carry the title: %s", async (_name, id, covers, suffix) => {
      const f = fake();
      const s: Step = { id, covers, tier: "fast", lane: "static", command: "c", timeoutMs: 60_000, run: async (ctx) => (ctx.log("(fail) t1 [1ms]"), { status: "FAIL", tests: { passed: 0, failed: 1, skipped: 0 } }) };
      await go([s], f);
      expect(f.lines.map((l) => l.split(" [")[0]?.split(" tests")[0])).toEqual([`START ${id}${suffix}`, `FAIL-SO-FAR ${id}${suffix}: t1`, `END ${id} FAIL 0.0s${suffix}`]);
    });

    test("a log that does not grow for 2 minutes is STALE, exit 3, siblings go on", async () => {
      const f = fake();
      const a = blocked("a");
      let finishSibling: () => void = () => undefined;
      const siblingFinished = new Promise<void>((done) => { finishSibling = done; });
      const out = go([a.step, { id: "b", tier: "fast", lane: "static", command: "b", timeoutMs: 60_000, run: async () => ({ status: "PASS" }) }], f, {}, {
        afterStep: async (s) => { if (s.id === "b") finishSibling(); },
      });
      // Advance fake time only after the scheduler has removed the healthy sibling.
      await siblingFinished;
      f.advance(120_000);
      f.fireHeartbeat();
      const done = await out;
      expect([statusOf(done, "a"), statusOf(done, "b")]).toEqual(["STALE", "PASS"]);
      expect(f.errors).toEqual(["STALE: a"]);
      expect(exitCodeOf(done)).toBe(ExitCode.Stale);
    });

    test("the per-step timeout marks the step STALE", async () => {
      const f = fake();
      const a = blocked("a");
      const out = go([a.step], f);
      await tick();
      f.fireTimeouts();
      expect(statusOf(await out, "a")).toBe("STALE");
    });
  });
});


describe("report", () => {
  const META: ReportMeta = { commit: "abc", dirty: false, awsProfile: "root-dev", awsAccount: undefined, models: [], usdPerModel: {}, warnings: [], tiers: ["fast", "live"], gate: false };

  async function outcome(): Promise<RunOutcome> {
    const f = fake();
    const p = probe();
    const slow = (id: string, lane: Step["lane"]): Step => ({ ...step(id, lane, p), run: async () => (f.advance(10_000), { status: "PASS" as const }) });
    return go([slow("a", "static"), slow("b", "static"), step("l", "live", p)], f, {}, { preflight: async () => ({ ok: false, reason: "sso_expired" }) });
  }

  test("skipped count on the first line, and a tier that did not run is not a pass", async () => {
    const report = buildReport(META, await outcome());
    expect(renderReport(report).split("\n")[0]).toStartWith("skipped: 1");
    expect(report.tierStatus).toEqual({ fast: "PASS", live: "SKIP", app: "NOT RUN" });
  });

  test("lane wall times and the time saved against serial", () => {
    const record = { seconds: 10 } as never;
    const out: RunOutcome = { records: [record, record, record], laneWallMs: { static: 12_000 }, wallMs: 12_000, usd: 0, budgetExceeded: false, precondition: undefined, account: undefined };
    const report = buildReport(META, out);
    expect([report.laneWallSeconds.static, report.serialSeconds, report.savedSeconds]).toEqual([12, 30, 18]);
  });
});

describe("acquireLock", () => {
  const lockIn = (content?: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "golden-lock-"));
    const path = join(dir, ".lock");
    if (content !== undefined) writeFileSync(path, content);
    return path;
  };

  test.each([
    ["no lock", undefined, true],
    ["a lock of a dead pid", "2147483646", true],
    ["a lock with garbage", "not a pid", true],
    ["a lock of a running pid", String(process.ppid), false],
  ])("%s", (_name, content, taken) => {
    const path = lockIn(content);
    try {
      expect(acquireLock(path)).toBe(taken);
    } finally {
      rmSync(path, { force: true });
    }
  });
});

describe("createLogAppender", () => {
  test("many lines are one write per flush, in order, and none is written before the flush", () => {
    const writes: Array<[string, string]> = [];
    const scheduled: Array<() => void> = [];
    const log = createLogAppender((path, text) => writes.push([path, text]), (fn) => scheduled.push(fn));
    for (let i = 0; i < 1000; i++) log.append("a.log", `line ${i}`);
    log.append("b.log", "other");
    expect(writes).toEqual([]);
    expect(scheduled).toHaveLength(1);
    scheduled[0]?.();
    expect(writes).toHaveLength(2);
    expect(writes[0]?.[1].startsWith("line 0\nline 1\n")).toBe(true);
    expect(writes[1]).toEqual(["b.log", "other\n"]);
    log.append("a.log", "later");
    expect(scheduled).toHaveLength(2);
  });
});

describe("isolated static app shards", () => {
  test("an alone static step starts after every parallel static worker has ended", async () => {
    const f = fake();
    const p = probe();
    const solo = { ...step("app", "static", p), alone: true };
    await go([solo, step("a", "static", p), step("b", "static", p)], f);
    expect(p.events.indexOf("start:app")).toBeGreaterThan(p.events.indexOf("end:a"));
    expect(p.events.indexOf("start:app")).toBeGreaterThan(p.events.indexOf("end:b"));
    expect(p.active).toBe(0);
  });

  test("a timeout waits for app shutdown, retains counts and halts later work", async () => {
    const f = fake();
    let release: () => void = () => undefined;
    const drained = new Promise<void>((done) => { release = done; });
    let cancelled = false;
    let finished = false;
    const app: Step = {
      id: "app", tier: "fast", lane: "static", alone: true, settlesOnAbort: true, command: "shards", timeoutMs: 100,
      run: async (ctx) => {
        ctx.signal.addEventListener("abort", () => { cancelled = true; });
        await drained;
        return { status: "FAIL", halt: true, tests: { passed: 4, failed: 1, skipped: 2 } };
      },
    };
    const p = probe();
    let preflights = 0;
    const running = go([app, step("later", "full", p), step("live", "live", p), step("desktop", "app", p)], f, {}, {
      preflight: async () => { preflights++; return { ok: true, account: "unused" }; },
    }).then((out) => { finished = true; return out; });
    await tick();
    f.fireTimeouts();
    await tick();
    expect(cancelled).toBe(true);
    expect(finished).toBe(false);
    release();
    const out = await running;
    expect(out.records[0]).toMatchObject({ status: "STALE", tests: { passed: 4, failed: 1, skipped: 2 } });
    expect(statusOf(out, "later")).toBe("SKIP");
    expect(statusOf(out, "live")).toBe("SKIP");
    expect(statusOf(out, "desktop")).toBe("SKIP");
    expect(preflights).toBe(0);
    expect(p.events).toEqual([]);
  });
});

test("owned cleanup capability survives until pipe drain and replaces numeric PID fallback", async () => {
  const registry = new ProcessRegistry();
  let requests = 0;
  registry.add(4242, "app", () => { requests++; if (requests === 1) throw new Error("unconfirmed job cleanup"); });
  await expect(registry.stopAll(() => { throw new Error("must not kill a reused PID"); })).rejects.toThrow("Golden process cleanup failed");
  expect(await registry.stopAll(() => { throw new Error("must not kill a reused PID"); })).toBe(1);
  expect(requests).toBe(2);
});

test("async owned cleanup keeps registration until exit and pipe drain are confirmed", async () => {
  const registry = new ProcessRegistry();
  let confirm: () => void = () => undefined;
  const closed = new Promise<void>((done) => { confirm = done; });
  let requested = false;
  let settled = false;
  registry.add(4242, "app", async () => { requested = true; await closed; });
  const cleanup = registry.stopAll(() => { throw new Error("numeric fallback forbidden"); }).then((count) => { settled = true; return count; });
  await Promise.resolve();
  expect(requested).toBe(true);
  expect(settled).toBe(false);
  confirm();
  expect(await cleanup).toBe(1);
  expect(await registry.stopAll(() => { throw new Error("already removed"); })).toBe(0);
});
