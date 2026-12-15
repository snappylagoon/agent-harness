/**
 * The golden gate runner (docs/specs/GOLDEN_TESTS_PLAN.md, section 5).
 *
 * `bun scripts/Golden.ts [--tier=fast|live|app|all] [--skip-ollama] [--skip-live] [--only=<id>]
 *  [--report=<dir>] [--jobs=<n>] [--live-jobs=<n>] [--max-usd=<n>] [--calibrate <n>]`
 * `--only` takes one id or a comma list (`--only=G01,G02`). `--from-diff=<base>` (or `--from-diff <base>`) runs only the ids
 * scripts/golden/path-map.json maps the changed paths of `git diff <base>...HEAD` to (never the full suite).
 *
 * Everything above `main` is pure (clock, timers, logger and runners are injected), so the tests
 * need no process spawning. The real steps are built in scripts/golden/Steps.ts, the report and
 * calibration files are written by scripts/golden/Report.ts; `main` loads both on demand.
 * The runner never kills by image name and never touches a process it did not start.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { descriptionText, stepTitles, titleText } from "../tests/golden/support/Titles";
import { advance, expectedTotals, formatFinal, formatHeartbeat, formatOverall, overallOf, startProgress } from "./golden/Progress";
import type { Progress } from "./golden/Progress";

// ---------------------------------------------------------------------------------------------
// Exit codes
// ---------------------------------------------------------------------------------------------

export const ExitCode = {
  Pass: 0,
  Fail: 1,
  Precondition: 2,
  Stale: 3,
  Budget: 4,
} as const;
export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export const STALE_LIMIT_MS = 2 * 60 * 1000;
export const HEARTBEAT_MS = 30 * 1000;
export const LIVE_ENV = { LIVE: "1", AWS_PROFILE: "apex-dev", AWS_REGION: "eu-west-1" } as const;
export const PROCESS_PREFIX = "agent-harness-golden-";

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

export type Tier = "fast" | "live" | "app";
export type TierFlag = Tier | "all";

export type GoldenArgs = {
  tier: TierFlag;
  skipOllama: boolean;
  skipLive: boolean;
  /** Ids to run (`--only`, or the result of `--from-diff`); a step matches by its id or an id it covers. */
  only: string[] | undefined;
  /** `--from-diff`: the git base ref whose diff to HEAD selects the ids. */
  fromDiff: string | undefined;
  report: string;
  jobs: number;
  liveJobs: number;
  maxUsd: number | undefined;
  /** Run the live tier this many times and write calibration.md and calibration.json (never a gate). */
  calibrate: number | undefined;
};

export type ParsedArgs = { ok: true; args: GoldenArgs } | { ok: false; error: string };

export const DEFAULT_REPORT_DIR = "work/golden/report";

function positiveInt(text: string): number | undefined {
  return /^[1-9]\d*$/.test(text) ? parseInt(text, 10) : undefined;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const args: GoldenArgs = { tier: "all", skipOllama: false, skipLive: false, only: undefined, fromDiff: undefined, report: DEFAULT_REPORT_DIR, jobs: 3, liveJobs: 3, maxUsd: undefined, calibrate: undefined };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i] as string;
    const eq = raw.indexOf("=");
    const name = eq < 0 ? raw : raw.slice(0, eq);
    const value = eq < 0 ? undefined : raw.slice(eq + 1);
    if (name === "--skip-ollama" && value === undefined) args.skipOllama = true;
    else if (name === "--skip-live" && value === undefined) args.skipLive = true;
    else if (name === "--tier" && (value === "fast" || value === "live" || value === "app" || value === "all")) args.tier = value;
    else if ((name === "--only" || name === "--report") && value) {
      if (name === "--only") {
        const ids = value.split(",").map((id) => id.trim()).filter((id) => id !== "");
        if (ids.length === 0) return { ok: false, error: `--only needs at least one id, got "${value}"` };
        args.only = ids;
      } else args.report = value;
    } else if ((name === "--jobs" || name === "--live-jobs") && value !== undefined) {
      const n = positiveInt(value);
      if (n === undefined) return { ok: false, error: `${name} needs a positive integer, got "${value}"` };
      if (name === "--jobs") args.jobs = n;
      else args.liveJobs = n;
    } else if (name === "--from-diff") {
      const base = value ?? argv[++i] ?? "";
      if (base === "" || base.startsWith("-")) return { ok: false, error: `--from-diff needs a git ref, got "${base}"` };
      args.fromDiff = base;
    } else if (name === "--calibrate") {
      const text = value ?? argv[++i] ?? "";
      const n = positiveInt(text);
      if (n === undefined) return { ok: false, error: `--calibrate needs a positive integer, got "${text}"` };
      args.calibrate = n;
    } else if (name === "--max-usd" && value !== undefined) {
      const n = Number(value);
      if (value === "" || !Number.isFinite(n) || n <= 0) return { ok: false, error: `--max-usd needs a positive number, got "${value}"` };
      args.maxUsd = n;
    } else return { ok: false, error: `bad argument: ${raw}` };
  }
  if (args.calibrate !== undefined && ((args.tier !== "live" && args.tier !== "all") || args.skipLive)) {
    return { ok: false, error: "--calibrate runs the live tier: use --tier=live or --tier=all, without --skip-live" };
  }
  if (args.fromDiff !== undefined && args.only !== undefined) return { ok: false, error: "--from-diff and --only select the same thing: use one" };
  return { ok: true, args };
}

// ---------------------------------------------------------------------------------------------
// STALE, allow list
// ---------------------------------------------------------------------------------------------

/** True when the log has not grown for `limitMs`. */
export function staleOf(lastGrowthMs: number, nowMs: number, limitMs: number = STALE_LIMIT_MS): boolean {
  return nowMs - lastGrowthMs >= limitMs;
}

/** Same text as scripts/EvaluateDecisions.ts. */
export function printStale(step: string, error: (line: string) => void): void {
  error(`STALE: ${step}`);
}

/** The lines of `lines` that no pattern of `allow` covers (a pattern is a RegExp or a plain substring). */
export function unallowed(lines: readonly string[], allow: readonly (RegExp | string)[]): string[] {
  return lines.filter((line) => !allow.some((p) => (typeof p === "string" ? line.includes(p) : p.test(line))));
}

// ---------------------------------------------------------------------------------------------
// SSO pre-flight
// ---------------------------------------------------------------------------------------------

export type CommandOutput = { exitCode: number; stdout: string; stderr: string };
export type CommandRunner = (command: readonly string[]) => Promise<CommandOutput>;
export type Preflight = { ok: true; account: string } | { ok: false; reason: string };

export const STS_COMMAND = ["aws", "sts", "get-caller-identity", "--profile", "apex-dev"] as const;

const CREDENTIAL_FAILURES: readonly { reason: string; pattern: RegExp }[] = [
  { reason: "sso_expired", pattern: /token has expired|sso session.*(expired|invalid)|error loading sso token|sso login/i },
  { reason: "no_credentials", pattern: /unable to locate credentials|nocredentialproviders|profile .* could not be found|no credentials/i },
  { reason: "access_denied", pattern: /accessdenied|access denied|not authorized/i },
];

export function classifyCaller(out: CommandOutput): Preflight {
  if (out.exitCode === 0) {
    try {
      const account = (JSON.parse(out.stdout) as { Account?: unknown }).Account;
      if (typeof account === "string" && account !== "") return { ok: true, account };
    } catch {
      // falls through to the unknown answer
    }
    return { ok: false, reason: "unreadable_identity" };
  }
  const text = `${out.stdout}\n${out.stderr}`;
  const hit = CREDENTIAL_FAILURES.find((f) => f.pattern.test(text));
  return { ok: false, reason: hit ? hit.reason : "aws_failed" };
}

export async function ssoPreflight(run: CommandRunner): Promise<Preflight> {
  try {
    return classifyCaller(await run(STS_COMMAND));
  } catch (cause) {
    return { ok: false, reason: `aws_missing: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
}

// ---------------------------------------------------------------------------------------------
// LiveHost shell
// ---------------------------------------------------------------------------------------------

export type LiveRun<T> = { ran: true; value: T } | { ran: false; status: "SKIP"; reason: string };

/** Live steps run only when the owner opted in with LIVE=1; they then get the live environment. */
export class LiveHost {
  constructor(private readonly env: Readonly<Record<string, string | undefined>>) {}

  enabled(): boolean {
    return this.env.LIVE === "1";
  }

  liveEnv(): Record<string, string> {
    return { ...LIVE_ENV };
  }

  async run<T>(work: (env: Record<string, string>) => Promise<T>): Promise<LiveRun<T>> {
    if (!this.enabled()) return { ran: false, status: "SKIP", reason: "LIVE is not 1" };
    return { ran: true, value: await work(this.liveEnv()) };
  }
}

// ---------------------------------------------------------------------------------------------
// Lane scheduler
// ---------------------------------------------------------------------------------------------

export type Lane = "static" | "full" | "live" | "app";
/** PRECONDITION: a credential or tool the step needs is missing (exit 2), never a test failure. */
export type StepStatus = "PASS" | "FAIL" | "SKIP" | "STALE" | "PRECONDITION";
export type TestCounts = { passed: number; failed: number; skipped: number };

export type StepResult = {
  status: StepStatus;
  tests?: TestCounts;
  usd?: number;
  /** Cost per model, summed into the report. */
  usdPerModel?: Record<string, number>;
  reason?: string;
  /** The step was run a second time after a provider throttle. */
  retried?: boolean;
};

export type StepContext = {
  id: string;
  logPath: string;
  /** Appends a line to the step log; growth of the log is what the stale rule watches. */
  log: (line: string) => void;
  signal: AbortSignal;
};

export type Step = {
  id: string;
  tier: Tier;
  lane: Lane;
  command: string;
  alone?: boolean;
  /** Runs and is reported, but its failure never fails the gate. */
  advisory?: boolean;
  /** Other ids this step answers to for `--only` (a file holding several manifests). */
  covers?: readonly string[];
  timeoutMs: number;
  costUsd?: (result: StepResult) => number;
  run: (ctx: StepContext) => Promise<StepResult>;
};

export type StepRecord = {
  id: string;
  /** Titles and descriptions of the golden ids the step answers to (tests/golden/support/Titles.ts); empty for an unknown id. */
  title?: string;
  description?: string;
  tier: Tier;
  lane: Lane;
  command: string;
  status: StepStatus;
  reason: string | undefined;
  startedAt: number;
  endedAt: number;
  seconds: number;
  tests: TestCounts;
  logPath: string;
  advisory?: boolean;
  retried?: boolean;
};

export type SchedulerDeps = {
  now: () => number;
  /** Repeating timer; returns the stop function. */
  every: (fire: () => void, ms: number) => () => void;
  /** One-shot timer; returns the cancel function. */
  after: (fire: () => void, ms: number) => () => void;
  log: (line: string) => void;
  error: (line: string) => void;
  appendLog: (path: string, line: string) => void;
};

export type SchedulerHooks = {
  preflight?: () => Promise<Preflight>;
  /** Always runs, in a finally. */
  cleanup?: () => Promise<void> | void;
};

export type SchedulerOptions = { jobs: number; liveJobs: number; maxUsd: number | undefined; reportDir: string; heartbeatMs?: number; staleMs?: number; /** Tests per step in the previous report: the `~N` of the progress lines. */ expected?: Readonly<Record<string, number>> };

export type RunOutcome = {
  records: StepRecord[];
  laneWallMs: Partial<Record<Lane, number>>;
  wallMs: number;
  usd: number;
  budgetExceeded: boolean;
  precondition: string | undefined;
  account: string | undefined;
  usdPerModel?: Record<string, number>;
};

const NO_TESTS: TestCounts = { passed: 0, failed: 0, skipped: 0 };

/** Runs `items` with at most `limit` at once; a throwing worker never stops the others. */
export async function runPool<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++] as T;
      await worker(item).catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
}

type Running = { startedAt: number; lastGrowth: number; lastLine: string; progress: Progress; end: (status: StepStatus, reason: string) => void };

export async function runSchedule(steps: readonly Step[], options: SchedulerOptions, deps: SchedulerDeps, hooks: SchedulerHooks = {}): Promise<RunOutcome> {
  const records: StepRecord[] = [];
  const laneWallMs: Partial<Record<Lane, number>> = {};
  const running = new Map<string, Running>();
  const staleMs = options.staleMs ?? STALE_LIMIT_MS;
  const perModel: Record<string, number> = {};
  const outcome = { usd: 0, budgetExceeded: false, precondition: undefined as string | undefined, account: undefined as string | undefined };
  const t0 = deps.now();
  const expected = options.expected ?? {};
  /** `[steps k/N] tests done X of ~N`: the whole run, as of now. */
  const overall = (): string =>
    formatOverall(
      overallOf(
        steps.map((s) => {
          const record = records.find((r) => r.id === s.id);
          return { id: s.id, finished: record?.tests, running: running.get(s.id)?.progress };
        }),
        expected,
        records.length,
      ),
    );

  const skip = (step: Step, reason: string): void => {
    const at = deps.now();
    deps.log(`SKIP ${step.id}: ${reason}`);
    records.push({ id: step.id, tier: step.tier, lane: step.lane, command: step.command, status: "SKIP", reason, startedAt: at, endedAt: at, seconds: 0, tests: NO_TESTS, logPath: "" });
  };

  const execute = async (step: Step): Promise<void> => {
    if (outcome.budgetExceeded) return skip(step, "budget");
    const logPath = join(options.reportDir, `${step.id}.log`);
    const titles = stepTitles(step.id, step.covers);
    const suffix = titles.length > 0 ? ` ${titleText(titles)}` : "";
    const startedAt = deps.now();
    const abort = new AbortController();
    let settle: (v: { status: StepStatus; reason: string }) => void = () => undefined;
    const ended = new Promise<{ status: StepStatus; reason: string }>((resolve) => (settle = resolve));
    const entry: Running = { startedAt, lastGrowth: startedAt, lastLine: "", progress: startProgress(), end: (status, reason) => settle({ status, reason }) };
    running.set(step.id, entry);
    const ctx: StepContext = {
      id: step.id,
      logPath,
      signal: abort.signal,
      log: (line) => {
        entry.lastGrowth = deps.now();
        entry.lastLine = line;
        const next = advance(entry.progress, line, step.id);
        entry.progress = next.state;
        if (next.failed !== undefined) deps.log(`FAIL-SO-FAR ${step.id}${suffix}: ${next.failed}`);
        deps.appendLog(logPath, line);
      },
    };
    deps.log(`START ${step.id}${suffix} [${step.lane}] ${step.command} ${overall()}`);
    const cancelTimeout = deps.after(() => entry.end("STALE", "timeout"), step.timeoutMs);
    let result: StepResult;
    let status: StepStatus;
    let reason: string | undefined;
    try {
      const work = step.run(ctx).then(
        (r) => ({ done: r }),
        (e: unknown) => ({ threw: e instanceof Error ? e.message : String(e) }),
      );
      const first = await Promise.race([work, ended]);
      if ("done" in first) {
        result = first.done;
        status = result.status;
        reason = result.reason;
      } else if ("threw" in first) {
        result = { status: "FAIL" };
        status = "FAIL";
        reason = `threw: ${first.threw}`;
      } else {
        abort.abort();
        result = { status: "FAIL" };
        status = first.status;
        reason = first.reason;
        printStale(step.id, deps.error);
      }
    } finally {
      cancelTimeout();
      running.delete(step.id);
    }
    const endedAt = deps.now();
    const seconds = (endedAt - startedAt) / 1000;
    records.push({ id: step.id, title: titleText(titles), description: descriptionText(titles), tier: step.tier, lane: step.lane, command: step.command, status, reason, startedAt, endedAt, seconds, tests: result.tests ?? NO_TESTS, logPath, advisory: step.advisory, retried: result.retried });
    deps.log(`END ${step.id} ${status} ${seconds.toFixed(1)}s${suffix} ${formatFinal(result.tests ?? NO_TESTS)} ${overall()}`);
    if (step.costUsd && status !== "STALE") outcome.usd += step.costUsd(result);
    else if (result.usd) outcome.usd += result.usd;
    for (const [model, usd] of Object.entries(result.usdPerModel ?? {})) perModel[model] = (perModel[model] ?? 0) + usd;
    if (options.maxUsd !== undefined && outcome.usd > options.maxUsd) outcome.budgetExceeded = true;
  };

  const lane = async (name: Lane, work: () => Promise<void>): Promise<void> => {
    const from = deps.now();
    await work();
    laneWallMs[name] = deps.now() - from;
  };
  const of = (name: Lane): Step[] => steps.filter((s) => s.lane === name);
  const sequential = async (list: readonly Step[]): Promise<void> => {
    for (const step of list) await execute(step).catch(() => undefined);
  };

  const stopHeartbeat = deps.every(() => {
    const now = deps.now();
    for (const [id, r] of running) {
      deps.log(formatHeartbeat(id, Math.round((now - r.startedAt) / 1000), r.progress, expected[id], r.lastLine || "(no output yet)"));
      if (staleOf(r.lastGrowth, now, staleMs)) r.end("STALE", "log did not grow");
    }
  }, options.heartbeatMs ?? HEARTBEAT_MS);

  try {
    await lane("static", () => runPool(of("static"), options.jobs, execute));
    await lane("full", () => sequential(of("full")));
    const liveSteps = of("live");
    if (liveSteps.length > 0) {
      await lane("live", async () => {
        const check = hooks.preflight ? await hooks.preflight() : ({ ok: true, account: "" } as const);
        if (!check.ok) {
          outcome.precondition = check.reason;
          for (const step of liveSteps) skip(step, `precondition: ${check.reason}`);
          return;
        }
        outcome.account = check.account || undefined;
        await runPool(liveSteps.filter((s) => !s.alone), options.liveJobs, execute);
        await sequential(liveSteps.filter((s) => s.alone));
      });
    }
    const appSteps = of("app");
    if (appSteps.length > 0) {
      if (liveSteps.length > 0 && hooks.preflight && !outcome.precondition) {
        const again = await hooks.preflight();
        if (!again.ok) outcome.precondition = again.reason;
      }
      await lane("app", () => sequential(appSteps));
    }
  } finally {
    stopHeartbeat();
    await hooks.cleanup?.();
  }
  return { records, laneWallMs, wallMs: deps.now() - t0, usd: outcome.usd, budgetExceeded: outcome.budgetExceeded, precondition: outcome.precondition, account: outcome.account, usdPerModel: perModel };
}

export function exitCodeOf(outcome: Pick<RunOutcome, "records" | "budgetExceeded" | "precondition">): ExitCodeValue {
  if (outcome.precondition) return ExitCode.Precondition;
  const counted = outcome.records.filter((r) => !r.advisory);
  if (outcome.records.some((r) => r.status === "PRECONDITION")) return ExitCode.Precondition;
  if (counted.some((r) => r.status === "STALE")) return ExitCode.Stale;
  if (outcome.budgetExceeded) return ExitCode.Budget;
  if (counted.some((r) => r.status === "FAIL")) return ExitCode.Fail;
  return ExitCode.Pass;
}

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------

export type ReportMeta = {
  commit: string;
  dirty: boolean;
  awsProfile: string;
  awsAccount: string | undefined;
  models: string[];
  usdPerModel: Record<string, number>;
  warnings: string[];
  /** The tiers the run was asked for. */
  tiers: Tier[];
  /** False when --skip-live (or LIVE unset) left the live tier out. */
  gate: boolean;
};

export type TierStatus = "PASS" | "FAIL" | "STALE" | "SKIP" | "PRECONDITION" | "NOT RUN";

export type GoldenReport = {
  meta: ReportMeta;
  steps: StepRecord[];
  skipped: number;
  tierStatus: Record<Tier, TierStatus>;
  wallSeconds: number;
  laneWallSeconds: Partial<Record<Lane, number>>;
  serialSeconds: number;
  savedSeconds: number;
  exitCode: ExitCodeValue;
};

/** A tier that did not run is NOT RUN, never PASS; a failed advisory step does not fail its tier. */
export function tierStatusOf(tier: Tier, requested: readonly Tier[], steps: readonly StepRecord[]): TierStatus {
  const mine = steps.filter((s) => s.tier === tier);
  if (!requested.includes(tier) || mine.length === 0) return "NOT RUN";
  const counted = mine.filter((s) => !s.advisory);
  if (mine.some((s) => s.status === "PRECONDITION")) return "PRECONDITION";
  if (counted.some((s) => s.status === "STALE")) return "STALE";
  if (counted.some((s) => s.status === "FAIL")) return "FAIL";
  return mine.every((s) => s.status === "SKIP") ? "SKIP" : "PASS";
}

export function buildReport(meta: ReportMeta, outcome: RunOutcome): GoldenReport {
  const serialSeconds = outcome.records.reduce((sum, r) => sum + r.seconds, 0);
  const wallSeconds = outcome.wallMs / 1000;
  const laneWallSeconds: Partial<Record<Lane, number>> = {};
  for (const [name, ms] of Object.entries(outcome.laneWallMs)) laneWallSeconds[name as Lane] = (ms as number) / 1000;
  return {
    meta,
    steps: outcome.records,
    skipped: outcome.records.filter((r) => r.status === "SKIP").length,
    tierStatus: { fast: tierStatusOf("fast", meta.tiers, outcome.records), live: tierStatusOf("live", meta.tiers, outcome.records), app: tierStatusOf("app", meta.tiers, outcome.records) },
    wallSeconds,
    laneWallSeconds,
    serialSeconds,
    savedSeconds: Math.max(0, serialSeconds - wallSeconds),
    exitCode: exitCodeOf(outcome),
  };
}

export function renderReport(report: GoldenReport): string {
  const m = report.meta;
  const lines = [
    `skipped: ${report.skipped} | exit ${report.exitCode} | ${m.gate ? "gate" : "NOT A MERGE GATE (live tier left out)"}`,
    `commit ${m.commit}${m.dirty ? " (dirty)" : ""} | aws ${m.awsProfile} ${m.awsAccount ?? "(none)"}`,
    `tiers: ${(Object.entries(report.tierStatus) as [Tier, TierStatus][]).map(([t, s]) => `${t}=${s}`).join(" ")}`,
    `wall ${report.wallSeconds.toFixed(1)}s | serial ${report.serialSeconds.toFixed(1)}s | saved ${report.savedSeconds.toFixed(1)}s`,
    `lanes: ${Object.entries(report.laneWallSeconds).map(([l, s]) => `${l}=${(s as number).toFixed(1)}s`).join(" ") || "(none)"}`,
    `models: ${m.models.join(", ") || "(none)"} | usd: ${Object.entries(m.usdPerModel).map(([k, v]) => `${k}=${v.toFixed(4)}`).join(" ") || "0"}`,
    ...m.warnings.map((w) => `warning: ${w}`),
    "",
  ];
  for (const s of report.steps) {
    const t = s.tests;
    lines.push(`${(s.advisory && s.status === "FAIL" ? "ADV" : s.status).padEnd(5)} ${s.id} [${s.tier}/${s.lane}] ${s.seconds.toFixed(1)}s tests ${t.passed}/${t.failed}/${t.skipped} ${s.logPath}${s.reason ? ` (${s.reason})` : ""}${s.retried ? " (retried once: provider throttle)" : ""} :: ${s.command}`);
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// Step selection, lock, processes, main
// ---------------------------------------------------------------------------------------------

export function selectSteps(steps: readonly Step[], args: Pick<GoldenArgs, "tier" | "only" | "skipLive">): Step[] {
  return steps.filter((s) => (args.tier === "all" || s.tier === args.tier) && (!args.only || args.only.some((id) => s.id === id || !!s.covers?.includes(id))) && !(args.skipLive && s.tier === "live"));
}

/** The processes the runner itself started; cleanup stops only these. */
export class ProcessRegistry {
  private readonly pids = new Map<number, string>();

  static nameOf(id: string): string {
    return `${PROCESS_PREFIX}${id}`;
  }

  add(pid: number, id: string): void {
    this.pids.set(pid, ProcessRegistry.nameOf(id));
  }

  remove(pid: number): void {
    this.pids.delete(pid);
  }

  /** Stops each registered pid by its own pid (never by image name). */
  stopAll(stop: (pid: number) => void): number {
    const count = this.pids.size;
    for (const pid of this.pids.keys()) stop(pid);
    this.pids.clear();
    return count;
  }
}

export const LOCK_FILE = "work/golden/.lock";

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The disk and process calls of the lock, injectable so a test needs no disk and no real pid. */
export type LockDeps = {
  mkdir: (dir: string) => void;
  /** Creates the file with the pid text; throws when it exists. */
  create: (path: string, text: string) => void;
  read: (path: string) => string;
  remove: (path: string) => void;
  alive: (pid: number) => boolean;
  pid: number;
};

export const REAL_LOCK_DEPS: LockDeps = {
  mkdir: (dir) => void mkdirSync(dir, { recursive: true }),
  create: (path, text) => writeFileSync(path, text, { flag: "wx" }),
  read: (path) => readFileSync(path, "utf8"),
  remove: (path) => rmSync(path, { force: true }),
  alive: pidAlive,
  pid: process.pid,
};

/** Takes the lock file. A lock whose recorded pid is not running (an interrupted run) is stale: it is removed and taken over. */
export function acquireLock(path: string = LOCK_FILE, deps: LockDeps = REAL_LOCK_DEPS): boolean {
  deps.mkdir(dirname(path));
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      deps.create(path, String(deps.pid));
      return true;
    } catch {
      let holder = Number.NaN;
      try {
        holder = Number.parseInt(deps.read(path).trim(), 10);
      } catch {
        // the file vanished between the two calls: take it again
      }
      if (deps.alive(holder)) return false;
      deps.remove(path);
    }
  }
  return false;
}

export function releaseLock(path: string = LOCK_FILE, deps: LockDeps = REAL_LOCK_DEPS): void {
  deps.remove(path);
}

async function execCommand(command: readonly string[]): Promise<CommandOutput> {
  const child = Bun.spawn([...command], { stdout: "pipe", stderr: "pipe", env: { ...process.env } });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exitCode, stdout, stderr };
}

async function gitOut(args: string[]): Promise<string> {
  try {
    return (await execCommand(["git", ...args])).stdout.trim();
  } catch {
    return "";
  }
}

const LOG_FLUSH_MS = 200;

/**
 * Step logs are buffered and written in batches. One synchronous append per line cost about 0.6 ms on Windows, so a step that prints
 * a million lines (a failing test with a huge diff) blocked the event loop for minutes: no heartbeat, no stale check.
 */
export function createLogAppender(
  write: (path: string, text: string) => void,
  schedule: (flush: () => void, ms: number) => void = (fn, ms) => void setTimeout(fn, ms).unref(),
): { append: (path: string, line: string) => void; flush: () => void } {
  const pending = new Map<string, string[]>();
  let armed = false;
  const flush = (): void => {
    armed = false;
    for (const [path, lines] of pending) write(path, lines.join(""));
    pending.clear();
  };
  const append = (path: string, line: string): void => {
    const lines = pending.get(path);
    if (lines) lines.push(`${line}\n`);
    else pending.set(path, [`${line}\n`]);
    if (!armed) {
      armed = true;
      schedule(flush, LOG_FLUSH_MS);
    }
  };
  return { append, flush };
}

function goldenDeps(): SchedulerDeps {
  const logs = createLogAppender((path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, text);
  });
  process.on("exit", logs.flush);
  return {
    now: () => Date.now(),
    every: (fire, ms) => {
      const t = setInterval(fire, ms);
      return () => clearInterval(t);
    },
    after: (fire, ms) => {
      const t = setTimeout(fire, ms);
      return () => clearTimeout(t);
    },
    log: (line) => console.log(line),
    error: (line) => console.error(line),
    appendLog: logs.append,
  };
}

export async function main(argv: readonly string[]): Promise<ExitCodeValue> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    console.error(parsed.error);
    return ExitCode.Precondition;
  }
  const { args } = parsed;
  const host = new LiveHost(process.env);
  const liveOff = args.skipLive || !host.enabled();
  if (args.calibrate !== undefined && liveOff) {
    console.error("--calibrate needs LIVE=1 (it runs the live tier)");
    return ExitCode.Precondition;
  }
  const registry = new ProcessRegistry();
  const stepsModule = await import("./golden/Steps");
  const reportModule = await import("./golden/Report");
  const tier: TierFlag = args.calibrate !== undefined ? "live" : args.tier;
  const allSteps = stepsModule.buildSteps({ args, registry, root: process.cwd() });
  if (args.fromDiff !== undefined) {
    const diffModule = await import("./golden/DiffSelect");
    const known = allSteps.flatMap((s) => [s.id, ...(s.covers ?? [])]);
    const picked = await diffModule.selectFromDiff(args.fromDiff, async (gitArgs) => gitOut(gitArgs), diffModule.loadPathMap(), known);
    console.log(`from-diff ${args.fromDiff}: ${picked.paths.length} changed path(s), ${picked.reason}${picked.capped ? " (would cover every id: fixed set used)" : ""}`);
    console.log(`selected ids: ${picked.ids.join(", ") || "(none)"}`);
    if (picked.unmapped.length > 0) console.log(`unmapped paths (fallback added): ${picked.unmapped.join(", ")}`);
    if (picked.ids.length === 0) {
      console.error("--from-diff selects no golden id for this diff: nothing to run");
      return ExitCode.Precondition;
    }
    args.only = picked.ids;
  }
  const steps = selectSteps(allSteps, { tier, only: args.only, skipLive: liveOff });
  if (!acquireLock()) {
    console.error("another golden run holds work/golden/.lock");
    return ExitCode.Precondition;
  }
  const commit = await gitOut(["rev-parse", "HEAD"]);
  const dirty = (await gitOut(["status", "--porcelain"])) !== "";
  const tiers: Tier[] = tier === "all" ? ["fast", "live", "app"] : [tier];
  let spent = 0;
  // read before the run: the previous report says how many tests each step had; absent or old is no estimate
  const expected = expectedTotals(reportModule.readReport(args.report));
  const runOnce = async (reportDir: string, calibration: boolean): Promise<GoldenReport> => {
    const remaining = args.maxUsd === undefined ? undefined : Math.max(0.000001, args.maxUsd - spent);
    const outcome = await runSchedule(
      steps,
      { jobs: args.jobs, liveJobs: args.liveJobs, maxUsd: remaining, reportDir, expected },
      goldenDeps(),
      { preflight: () => ssoPreflight(execCommand), cleanup: () => void registry.stopAll((pid) => stepsModule.killTree(pid)) },
    );
    spent += outcome.usd;
    const usdPerModel = outcome.usdPerModel ?? {};
    const meta: ReportMeta = {
      commit,
      dirty,
      awsProfile: LIVE_ENV.AWS_PROFILE,
      awsAccount: outcome.account,
      models: Object.keys(usdPerModel),
      usdPerModel,
      warnings: calibration ? ["calibration run: not a merge gate"] : [],
      tiers,
      gate: tier === "all" && !liveOff && !calibration,
    };
    return buildReport(meta, outcome);
  };
  try {
    if (args.calibrate !== undefined) {
      const reports: GoldenReport[] = [];
      for (let n = 1; n <= args.calibrate; n++) {
        console.log(`CALIBRATION run ${n} of ${args.calibrate}`);
        const dir = join(args.report, `run-${n}`);
        const report = await runOnce(dir, true);
        reportModule.writeReport(dir, report);
        reports.push(report);
        if (report.exitCode === ExitCode.Precondition || report.exitCode === ExitCode.Budget) break;
      }
      const calibration = reportModule.calibrate(reports);
      reportModule.writeCalibration(args.report, calibration);
      console.log(`calibration: ${calibration.runs} run(s), flake rate ${(calibration.flakeRate * 100).toFixed(1)}%, advisory ${calibration.advisory.join(", ") || "(none)"}`);
      // A failing test is data for the calibration, not a failed command; the gate is never green.
      const worst = Math.max(...reports.map((r) => r.exitCode));
      return worst === ExitCode.Fail ? ExitCode.Pass : (worst as ExitCodeValue);
    }
    let report = await runOnce(args.report, false);
    if (args.only) report = reportModule.mergeReports(reportModule.readReport(args.report), report);
    const text = reportModule.writeReport(args.report, report);
    console.log(text.split("\n")[0]);
    return report.exitCode;
  } finally {
    releaseLock();
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
