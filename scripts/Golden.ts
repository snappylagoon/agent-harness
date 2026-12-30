import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunProvenance } from "./golden/Provenance";

import { descriptionText, stepTitles, titleText } from "../tests/golden/support/Titles";
import { advance, expectedTotals, formatFinal, formatHeartbeat, formatOverall, overallOf, startProgress } from "./golden/Progress";
import type { Progress } from "./golden/Progress";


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
export const LIVE_ENV = { LIVE: "1", AWS_PROFILE: "root-dev", AWS_REGION: "eu-west-1" } as const;
export const PROCESS_PREFIX = "agent-harness-golden-";


export type Tier = "fast" | "live" | "app";
export type TierFlag = Tier | "all";

export type GoldenArgs = {
  tier: TierFlag;
  skipOllama: boolean;
  skipLive: boolean;
  only: string[] | undefined;
  fromDiff: string | undefined;
  report: string;
  jobs: number;
  liveJobs: number;
  maxUsd: number | undefined;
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


export function staleOf(lastGrowthMs: number, nowMs: number, limitMs: number = STALE_LIMIT_MS): boolean {
  return nowMs - lastGrowthMs >= limitMs;
}

export function printStale(step: string, error: (line: string) => void): void {
  error(`STALE: ${step}`);
}

export function unallowed(lines: readonly string[], allow: readonly (RegExp | string)[]): string[] {
  return lines.filter((line) => !allow.some((p) => (typeof p === "string" ? line.includes(p) : p.test(line))));
}


export type CommandOutput = { exitCode: number; stdout: string; stderr: string };
export type CommandRunner = (command: readonly string[]) => Promise<CommandOutput>;
export type Preflight = { ok: true; account: string } | { ok: false; reason: string };

export const STS_COMMAND = ["aws", "sts", "get-caller-identity", "--profile", "root-dev"] as const;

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


export type LiveRun<T> = { ran: true; value: T } | { ran: false; status: "SKIP"; reason: string };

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


export type Lane = "static" | "full" | "live" | "app";
export type StepStatus = "PASS" | "FAIL" | "SKIP" | "STALE" | "PRECONDITION";
export type TestCounts = { passed: number; failed: number; skipped: number };

export type StepResult = {
  status: StepStatus;
  tests?: TestCounts;
  usd?: number;
  usdPerModel?: Record<string, number>;
  reason?: string;
  retried?: boolean;
  halt?: boolean;
};

export type StepContext = {
  id: string;
  logPath: string;
  log: (line: string) => void;
  signal: AbortSignal;
};

export type Step = {
  id: string;
  tier: Tier;
  lane: Lane;
  command: string;
  alone?: boolean;
  settlesOnAbort?: boolean;
  advisory?: boolean;
  covers?: readonly string[];
  timeoutMs: number;
  costUsd?: (result: StepResult) => number;
  run: (ctx: StepContext) => Promise<StepResult>;
};

export type StepRecord = {
  id: string;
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
  every: (fire: () => void, ms: number) => () => void;
  after: (fire: () => void, ms: number) => () => void;
  log: (line: string) => void;
  error: (line: string) => void;
  appendLog: (path: string, line: string) => void;
};

export type SchedulerHooks = {
  beforeStep?: (step: Step) => Promise<void>;
  afterStep?: (step: Step, record: StepRecord) => Promise<void>;
  preflight?: () => Promise<Preflight>;
  cleanup?: () => Promise<void> | void;
};

export type SchedulerOptions = { jobs: number; liveJobs: number; maxUsd: number | undefined; reportDir: string; heartbeatMs?: number; staleMs?: number;  expected?: Readonly<Record<string, number>> };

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
  let halted: string | undefined;
  const expected = options.expected ?? {};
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
    if (halted !== undefined) return skip(step, halted);
    await hooks.beforeStep?.(step);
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
        if (step.settlesOnAbort) {
          result.halt = true;
          const drained = await work;
          if ("done" in drained) result = { ...drained.done, halt: true };
        }
        status = first.status;
        reason = first.reason;
        printStale(step.id, deps.error);
      }
    } finally {
      cancelTimeout();
      running.delete(step.id);
    }
    if (result.halt) halted = `runner halted after ${step.id}: ${result.reason ?? reason ?? "resource failure"}`;
    const endedAt = deps.now();
    const seconds = (endedAt - startedAt) / 1000;
    const record: StepRecord = { id: step.id, title: titleText(titles), description: descriptionText(titles), tier: step.tier, lane: step.lane, command: step.command, status, reason, startedAt, endedAt, seconds, tests: result.tests ?? NO_TESTS, logPath, advisory: step.advisory, retried: result.retried };
    records.push(record);
    deps.log(`END ${step.id} ${status} ${seconds.toFixed(1)}s${suffix} ${formatFinal(result.tests ?? NO_TESTS)} ${overall()}`);
    if (step.costUsd && status !== "STALE") outcome.usd += step.costUsd(result);
    else if (result.usd) outcome.usd += result.usd;
    for (const [model, usd] of Object.entries(result.usdPerModel ?? {})) perModel[model] = (perModel[model] ?? 0) + usd;
    if (options.maxUsd !== undefined && outcome.usd > options.maxUsd) outcome.budgetExceeded = true;
    await hooks.afterStep?.(step, record);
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
    await lane("static", async () => {
      await runPool(of("static").filter((s) => !s.alone), options.jobs, execute);
      await sequential(of("static").filter((s) => s.alone));
    });
    await lane("full", () => sequential(of("full")));
    const liveSteps = of("live");
    if (liveSteps.length > 0) {
      await lane("live", async () => {
        if (halted !== undefined) {
          for (const step of liveSteps) skip(step, halted);
          return;
        }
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
      if (halted === undefined && liveSteps.length > 0 && hooks.preflight && !outcome.precondition) {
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


export type ReportMeta = {
  commit: string;
  dirty: boolean;
  awsProfile: string;
  awsAccount: string | undefined;
  models: string[];
  usdPerModel: Record<string, number>;
  warnings: string[];
  tiers: Tier[];
  gate: boolean;
};

export type TierStatus = "PASS" | "FAIL" | "STALE" | "SKIP" | "PRECONDITION" | "NOT RUN";

export type GoldenReport = {
  provenance?: RunProvenance;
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


export function selectSteps(steps: readonly Step[], args: Pick<GoldenArgs, "tier" | "only" | "skipLive">): Step[] {
  return steps.filter((s) => (args.tier === "all" || s.tier === args.tier) && (!args.only || args.only.some((id) => s.id === id || !!s.covers?.includes(id))) && !(args.skipLive && s.tier === "live"));
}

export class ProcessRegistry {
  private readonly pids = new Map<number, string>();
  private readonly ownedCleanup = new Map<number, () => void | Promise<void>>();

  static nameOf(id: string): string {
    return `${PROCESS_PREFIX}${id}`;
  }

  add(pid: number, id: string, cleanup?: () => void | Promise<void>): void {
    this.pids.set(pid, ProcessRegistry.nameOf(id));
    if (cleanup) this.ownedCleanup.set(pid, cleanup);
  }

  remove(pid: number): void {
    this.pids.delete(pid);
    this.ownedCleanup.delete(pid);
  }

  async stopAll(stop: (pid: number) => void): Promise<number> {
    const count = this.pids.size;
    const errors: unknown[] = [];
    for (const pid of [...this.pids.keys()]) {
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.resolve().then(this.ownedCleanup.get(pid) ?? (() => stop(pid))),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Golden cleanup confirmation timeout")), 15_000); }),
          ]);
        } finally { if (timer !== undefined) clearTimeout(timer); }
        this.remove(pid);
      }
      catch (error) { errors.push(error); }
    }
    if (errors.length > 0) throw new AggregateError(errors, "Golden process cleanup failed");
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

export type LockDeps = {
  mkdir: (dir: string) => void;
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

function goldenDeps(): SchedulerDeps & { flushLogs: () => void } {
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
    flushLogs: logs.flush,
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
  const provenanceModule = await import("./golden/Provenance");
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
  const expected = expectedTotals(reportModule.readReport(args.report));
  const runOnce = async (reportDir: string, calibration: boolean): Promise<GoldenReport> => {
    const remaining = args.maxUsd === undefined ? undefined : Math.max(0.000001, args.maxUsd - spent);
    const runsDir = join(reportDir, "runs");
    mkdirSync(runsDir, { recursive: true });
    const runDir = mkdtempSync(join(runsDir, "run-"));
    const runId = randomUUID();
    const startedAt = Date.now();
    const before = await provenanceModule.readSourceSnapshot(process.cwd());
    const inventory = provenanceModule.goldenInventory(allSteps, before.revision, { "Golden.ts": provenanceModule.bindFile(join(process.cwd(), "scripts/Golden.ts")).sha256, "Steps.ts": provenanceModule.bindFile(join(process.cwd(), "scripts/golden/Steps.ts")).sha256 });
    const inventoryPath = join(runDir, "inventory.json");
    writeFileSync(inventoryPath, JSON.stringify(inventory, null, 2), { flag: "wx" });
    const inventoryBinding = provenanceModule.bindFile(inventoryPath);
    const starts = new Map<string, Awaited<ReturnType<typeof provenanceModule.readSourceSnapshot>>>();
    const stepSources: Record<string, import("./golden/Provenance").StepBinding> = {};
    const bindingProblems: string[] = [];
    const deps = goldenDeps();
    const outcome = await runSchedule(
      steps,
      { jobs: args.jobs, liveJobs: args.liveJobs, maxUsd: remaining, reportDir: runDir, expected },
      deps,
      {
        preflight: () => ssoPreflight(execCommand),
        cleanup: async () => { await registry.stopAll((pid) => stepsModule.killTree(pid)); },
        beforeStep: async (step) => { starts.set(step.id, await provenanceModule.readSourceSnapshot(process.cwd())); },
        afterStep: async (step, record) => {
          const after = await provenanceModule.readSourceSnapshot(process.cwd());
          deps.flushLogs();
          try {
            const log = provenanceModule.bindFile(record.logPath);
            stepSources[step.id] = { runId, startedAt: record.startedAt, endedAt: record.endedAt, source: provenanceModule.sourceBinding(starts.get(step.id) ?? { revision: null, clean: false }, after), logSha256: log.sha256, log };
          } catch (error) { bindingProblems.push(`${step.id}: ${String(error)}`); }
        },
      },
    );
    deps.flushLogs();
    const after = await provenanceModule.readSourceSnapshot(process.cwd());
    for (const [id, stamp] of Object.entries(stepSources)) {
      try { if (provenanceModule.bindFile(stamp.log.path).sha256 !== stamp.logSha256) bindingProblems.push(`${id}: original log changed after step`); }
      catch (error) { bindingProblems.push(`${id}: ${String(error)}`); }
    }
    spent += outcome.usd;
    const usdPerModel = outcome.usdPerModel ?? {};
    const meta: ReportMeta = {
      commit: before.revision ?? commit,
      dirty: !before.clean || dirty,
      awsProfile: LIVE_ENV.AWS_PROFILE,
      awsAccount: outcome.account,
      models: Object.keys(usdPerModel),
      usdPerModel,
      warnings: calibration ? ["calibration run: not a merge gate"] : [],
      tiers,
      gate: tier === "all" && !liveOff && !calibration,
    };
    const report = buildReport(meta, outcome);
    const provenanceBase = {
      schemaVersion: 1 as const, producer: "agent-harness/golden-run@1" as const, mode: "fresh" as const, runId,
      startedAt, endedAt: Date.now(), source: provenanceModule.sourceBinding(before, after),
      inventory: inventoryBinding, inventorySha256: inventoryBinding.sha256, selectedIds: steps.map((step) => step.id),
      selection: { full: tier === "all" && !liveOff && !args.only && !args.fromDiff && !args.skipOllama, calibration }, stepSources,
    };
    const problems = [...bindingProblems, ...provenanceModule.freshAcceptanceProblems(report, inventory, provenanceBase)];
    report.provenance = { ...provenanceBase, acceptanceEligible: problems.length === 0, problems };
    reportModule.writeFreshReport(runDir, report);
    console.log(`FRESH GOLDEN ${runId}: ${join(runDir, "report.json")} (${problems.length === 0 ? "fresh execution eligible" : "not fresh acceptance evidence"})`);
    return report;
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
