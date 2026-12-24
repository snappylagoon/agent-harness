// `bun run stress:app`: the full desktop wrapper (docs/STRESS.md, "Full desktop"). It starts ONE isolated parallel instance of this checkout through
// scripts/DesktopParallel.ts with the stress-mock profile, samples its processes, probes the window with UI Automation, then stops only that instance.
// It never stops by image name and never calls stopStaleDesktop. All decisions are pure functions; the processes live in main() only.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";

import { DEFAULT_DEV_PORT } from "../../apps/agent-harness-app/DevPort";
import { PORT_FIRST, assertIsolated, findForeignApp, instancePaths, mainWorktreeOf, validateSlug } from "../DesktopParallel";
import type { RunRecord } from "../DesktopParallel";
import { instanceProcessesOf, listRunning } from "../StopStaleDesktop";
import type { Running } from "../StopStaleDesktop";
import { HostLogTail, formatDigest, heapSlopeMbPerHour, stats } from "./HostLogTail";
import type { HostLogDigest, Stats } from "./HostLogTail";
import { sampleRssMb, summarizeRss } from "./Metrics";
import type { RssSample, RssSummary } from "./Metrics";
import { acquireStressLock, lowerPriority } from "./Spawn";

const ROOT = resolve(import.meta.dir, "..", "..");
const PARALLEL_SCRIPT = join("scripts", "DesktopParallel.ts");
const PROBE_SCRIPT = join(import.meta.dir, "AppLive.ps1");

export const STALE_PREFIX = "STALE:";
export const DEFAULT_SLUG = "stress";
export const DEFAULT_DURATION_S = 60;
export const DEFAULT_PROBE_EVERY_S = 30;
export const DEFAULT_SAMPLE_EVERY_S = 5;
export const DEFAULT_READY_TIMEOUT_MIN = 30;
export const PROBE_TIMEOUT_MS = 20_000;
export const PROBE_FAILURES_FOR_VERDICT = 3;
export const STOP_TIMEOUT_MS = 120_000;
export const LOCK_TIMEOUT_MS = 120_000;
/** Image names of the processes of an instance. */
export const SHELL_IMAGE = "agent-harness-app.exe";
export const WEBVIEW_IMAGE = "msedgewebview2.exe";
export const HOST_IMAGE_PART = "agent-harness-api";
/** Design budgets (docs/specs/investigations/2026-12-23-stress-test-design.md): webview RSS below 1.5 GB, slope below 30 MB per hour. */
export const WEBVIEW_RSS_BUDGET_MB = 1536;
export const RSS_SLOPE_BUDGET_MB_PER_HOUR = 30;
/** A slope over a shorter span than this is noise: it is reported as skipped. */
export const MIN_SLOPE_SPAN_MS = 10 * 60_000;
export const DRIVER_DOOR_PARTS = ["stress", "driver.json"] as const;

export const ExitCode = { Pass: 0, Fail: 1, Stale: 2, BadArgs: 64, Interrupt: 130 } as const;

export type AppFlags = {
  readonly name: string;
  readonly durationS: number;
  readonly nice: boolean;
  readonly dryRun: boolean;
  readonly keep: boolean;
  readonly stop: boolean;
  readonly probeEveryS: number;
  readonly sampleEveryS: number;
  readonly readyTimeoutMin: number;
  readonly uia: boolean;
  readonly modelProfile: string;
};

const USAGE =
  "usage: bun run stress:app [--name SLUG] [--duration S] [--no-nice] [--dry-run] [--keep] [--stop] [--probe-every S] [--sample-every S] [--ready-timeout-min M] [--no-uia] [--model-profile NAME]";
const VALUE_FLAGS = ["name", "duration", "probe-every", "sample-every", "ready-timeout-min", "model-profile"];
const SWITCH_FLAGS = ["nice", "no-nice", "dry-run", "keep", "stop", "no-uia"];
/** The stress door profile of the full desktop (the host profile `stress-mock-wide` is for `bun run stress`). */
export const APP_PROFILE = "stress-mock";

/** Parses the command line. Throws a message with the usage on an unknown flag or a bad value. */
export function parseAppFlags(argv: readonly string[]): AppFlags {
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const inline = arg.indexOf("=");
    const key = arg.startsWith("--") ? (inline < 0 ? arg.slice(2) : arg.slice(2, inline)) : "";
    if (SWITCH_FLAGS.includes(key) && inline < 0) switches.add(key);
    else if (VALUE_FLAGS.includes(key)) {
      const value = inline < 0 ? argv[(i += 1)] : arg.slice(inline + 1);
      if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`missing value for --${key}\n${USAGE}`);
      values.set(key, value);
    } else throw new Error(`unknown argument "${arg}"\n${USAGE}`);
  }
  const whole = (key: string, fallback: number, min: number): number => {
    const raw = values.get(key);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min) throw new Error(`--${key} must be a whole number of at least ${min}\n${USAGE}`);
    return n;
  };
  return {
    name: validateSlug(values.get("name") ?? DEFAULT_SLUG),
    durationS: whole("duration", DEFAULT_DURATION_S, 1),
    nice: !switches.has("no-nice"),
    dryRun: switches.has("dry-run"),
    keep: switches.has("keep"),
    stop: switches.has("stop"),
    probeEveryS: whole("probe-every", DEFAULT_PROBE_EVERY_S, 1),
    sampleEveryS: whole("sample-every", DEFAULT_SAMPLE_EVERY_S, 1),
    readyTimeoutMin: whole("ready-timeout-min", DEFAULT_READY_TIMEOUT_MIN, 1),
    uia: !switches.has("no-uia"),
    modelProfile: values.get("model-profile") ?? APP_PROFILE,
  };
}

export type CheckoutFacts = {
  readonly root: string;
  readonly mainRoot: string;
  readonly dataDir: string;
  readonly originalDataDir: string;
  readonly running: readonly Running[];
  readonly records: readonly { readonly pid: number; readonly dataDir: string }[];
};

/** Refuses the main checkout, the default data folder and a checkout that runs a non-parallel app (the user's app). Throws a clear message. */
export function assertStressCheckout(facts: CheckoutFacts): void {
  assertIsolated({ dataDir: facts.dataDir, originalDataDir: facts.originalDataDir, port: PORT_FIRST, defaultPort: DEFAULT_DEV_PORT, root: facts.root, mainRoot: facts.mainRoot });
  const foreign = findForeignApp(facts.running, facts.root, facts.records);
  if (foreign !== undefined) throw new Error(`this checkout runs a non-parallel app (pid ${foreign.id}); use a dedicated worktree`);
}

/** The processes to lower: the tree of the instance plus the processes naming its data folder, without this process. */
export function niceTargets(running: readonly Running[], record: { readonly pid: number; readonly dataDir: string }, self: number = process.pid): Running[] {
  return instanceProcessesOf(running, record.pid, record.dataDir, self);
}

export const ProcessClass = { Host: "host", Webview: "webview", Shell: "shell", Other: "other" } as const;
export type ProcessClass = (typeof ProcessClass)[keyof typeof ProcessClass];
export const PROCESS_CLASSES: readonly ProcessClass[] = [ProcessClass.Host, ProcessClass.Webview, ProcessClass.Shell, ProcessClass.Other];

export function classifyProcess(row: Pick<Running, "name">): ProcessClass {
  const name = row.name.toLowerCase();
  if (name === SHELL_IMAGE) return ProcessClass.Shell;
  if (name === WEBVIEW_IMAGE) return ProcessClass.Webview;
  if (name.includes(HOST_IMAGE_PART)) return ProcessClass.Host;
  return ProcessClass.Other;
}

/** The MB per class of one tick; a pid without a sample counts for nothing. */
export function sumByClass(rows: readonly Running[], mbOf: ReadonlyMap<number, number>): Record<ProcessClass, number> {
  const sums: Record<ProcessClass, number> = { host: 0, webview: 0, shell: 0, other: 0 };
  for (const row of rows) sums[classifyProcess(row)] += mbOf.get(row.id) ?? 0;
  return sums;
}

export const Verdict = { Pass: "PASS", Fail: "FAIL", Skip: "SKIP" } as const;
export type Verdict = (typeof Verdict)[keyof typeof Verdict];

export type ClassSummary = RssSummary & { readonly slopeMbPerHour: number; readonly spanMs: number };

export function summarizeClass(samples: readonly RssSample[]): ClassSummary {
  const spanMs = samples.length < 2 ? 0 : samples[samples.length - 1]!.atMs - samples[0]!.atMs;
  return { ...summarizeRss(samples), slopeMbPerHour: heapSlopeMbPerHour(samples), spanMs };
}

export type BudgetLine = { readonly name: string; readonly verdict: Verdict; readonly text: string };

/** The budget rows: webview max RSS, and the slope of the host and the webview. A slope over a short span is skipped. */
export function budgetLines(byClass: Readonly<Record<ProcessClass, ClassSummary>>): BudgetLine[] {
  const lines: BudgetLine[] = [];
  const web = byClass.webview;
  if (web.samples === 0) lines.push({ name: "webview rss", verdict: Verdict.Skip, text: "no webview samples" });
  else lines.push({ name: "webview rss", verdict: web.maxMb < WEBVIEW_RSS_BUDGET_MB ? Verdict.Pass : Verdict.Fail, text: `max ${web.maxMb.toFixed(0)} MB, budget below ${WEBVIEW_RSS_BUDGET_MB} MB` });
  for (const cls of [ProcessClass.Host, ProcessClass.Webview] as const) {
    const s = byClass[cls];
    const name = `${cls} rss slope`;
    if (s.spanMs < MIN_SLOPE_SPAN_MS || Number.isNaN(s.slopeMbPerHour)) lines.push({ name, verdict: Verdict.Skip, text: `span ${Math.round(s.spanMs / 1000)} s is below ${MIN_SLOPE_SPAN_MS / 1000} s` });
    else lines.push({ name, verdict: s.slopeMbPerHour < RSS_SLOPE_BUDGET_MB_PER_HOUR ? Verdict.Pass : Verdict.Fail, text: `${s.slopeMbPerHour.toFixed(1)} MB/h, budget below ${RSS_SLOPE_BUDGET_MB_PER_HOUR} MB/h` });
  }
  return lines;
}

export type ProbeResult = { readonly ok: boolean; readonly ms: number; readonly error?: string };

/** Parses the last JSON line of AppLive.ps1 output. Anything else is a failed probe. */
export function parseProbeLine(output: string): ProbeResult {
  const line = output.split(/\r?\n/).map((one) => one.trim()).reverse().find((one) => one.startsWith("{"));
  if (line === undefined) return { ok: false, ms: 0, error: "no result line" };
  try {
    const parsed = JSON.parse(line) as { ok?: unknown; ms?: unknown; error?: unknown };
    const ms = typeof parsed.ms === "number" ? parsed.ms : 0;
    if (parsed.ok === true) return { ok: true, ms };
    return { ok: false, ms, error: typeof parsed.error === "string" ? parsed.error : "probe failed" };
  } catch {
    return { ok: false, ms: 0, error: "unreadable result line" };
  }
}

export type ProbeState = { readonly latencies: readonly number[]; readonly failures: number; readonly consecutive: number; readonly maxConsecutive: number };
export const INITIAL_PROBE_STATE: ProbeState = { latencies: [], failures: 0, consecutive: 0, maxConsecutive: 0 };

export function recordProbe(state: ProbeState, result: ProbeResult): ProbeState {
  if (result.ok) return { ...state, latencies: [...state.latencies, result.ms], consecutive: 0 };
  const consecutive = state.consecutive + 1;
  return { ...state, failures: state.failures + 1, consecutive, maxConsecutive: Math.max(state.maxConsecutive, consecutive) };
}

/** Three failures in a row mean the window does not answer. */
export function probeVerdict(state: ProbeState): { readonly verdict: Verdict; readonly text: string } {
  const latency: Stats = stats(state.latencies);
  if (state.maxConsecutive >= PROBE_FAILURES_FOR_VERDICT) return { verdict: Verdict.Fail, text: `window not responding: ${state.maxConsecutive} probes failed in a row` };
  return { verdict: Verdict.Pass, text: `${state.latencies.length} ok, ${state.failures} failed, p50=${latency.p50.toFixed(0)} ms max=${latency.max.toFixed(0)} ms` };
}

/** The command lines the wrapper runs: always bun and powershell with a script path, never an image name kill. */
export type CommandPlan = { readonly check: string[]; readonly start: string[]; readonly stop: string[]; readonly probe: (pid: number, slug: string) => string[] };

export function planStop(slug: string): string[] {
  return ["bun", PARALLEL_SCRIPT, "--name", slug, "--stop"];
}

export function planCommands(flags: Pick<AppFlags, "name" | "modelProfile" | "dryRun">): CommandPlan {
  const base = ["bun", PARALLEL_SCRIPT, "--name", flags.name, "--model-profile", flags.modelProfile];
  return {
    check: [...base, "--check"],
    start: flags.dryRun ? [...base, "--dry-run"] : base,
    stop: planStop(flags.name),
    probe: (pid, slug) => ["powershell", "-NoProfile", "-NonInteractive", "-File", PROBE_SCRIPT, "-AppPid", String(pid), "-Slug", slug],
  };
}

export type PlanFacts = { readonly flags: AppFlags; readonly root: string; readonly stateDir: string; readonly dataDir: string };

/** The text of `--dry-run`: what a run would do. */
export function planText(facts: PlanFacts): string[] {
  const { flags } = facts;
  const commands = planCommands(flags);
  return [
    `stress:app      ${flags.name}${flags.dryRun ? " (dry run: nothing is started)" : ""}`,
    `worktree        ${facts.root}`,
    `profile         ${flags.modelProfile} (the stress door file <data>/stress/driver.json is only checked for, never read or printed)`,
    `data folder     ${facts.dataDir}`,
    `state folder    ${facts.stateDir}`,
    `soak            ${flags.durationS} s after the window is ready; sample every ${flags.sampleEveryS} s`,
    `nice            ${flags.nice ? "on: every process of the instance goes to below normal priority on each tick" : "off"}`,
    `uia probe       ${flags.uia ? `every ${flags.probeEveryS} s, ${PROBE_FAILURES_FOR_VERDICT} failures in a row fail the run` : "off"}`,
    `ready timeout   ${flags.readyTimeoutMin} min`,
    `1 check         ${commands.check.join(" ")}`,
    `2 start         ${commands.start.join(" ")}`,
    `3 stop          ${flags.keep ? "skipped (--keep)" : commands.stop.join(" ")}`,
  ];
}

const t0 = Date.now();
const say = (line: string): void => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${line}`);

function readRecords(stateRoot: string): RunRecord[] {
  if (!existsSync(stateRoot)) return [];
  return readdirSync(stateRoot).flatMap((name) => {
    try {
      return [JSON.parse(readFileSync(join(stateRoot, name, "run.json"), "utf8")) as RunRecord];
    } catch {
      return [];
    }
  });
}

function runSync(argv: readonly string[], timeoutMs: number): { status: number | null; out: string } {
  const out = spawnSync(argv[0]!, argv.slice(1), { cwd: ROOT, encoding: "utf8", timeout: timeoutMs, windowsHide: true });
  return { status: out.status, out: `${out.stdout ?? ""}${out.stderr ?? ""}` };
}

async function probeWindow(pid: number, slug: string): Promise<ProbeResult> {
  const argv = planCommands({ name: slug, modelProfile: APP_PROFILE, dryRun: false }).probe(pid, slug);
  const proc = Bun.spawn(argv, { cwd: ROOT, stdout: "pipe", stderr: "pipe", stdin: "ignore", windowsHide: true });
  const timer = setTimeout(() => proc.kill(), PROBE_TIMEOUT_MS);
  try {
    const text = await new Response(proc.stdout as ReadableStream<Uint8Array>).text();
    await proc.exited;
    return parseProbeLine(text);
  } finally {
    clearTimeout(timer);
  }
}

function listProcesses(): Running[] | undefined {
  try {
    return listRunning();
  } catch {
    return undefined;
  }
}

async function main(): Promise<number> {
  let flags: AppFlags;
  try {
    flags = parseAppFlags(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return ExitCode.BadArgs;
  }
  const paths = instancePaths(flags.name, process.env);
  const stateRoot = join(process.env.LOCALAPPDATA ?? "", "agent-harness-parallel");
  const git = runSync(["git", "worktree", "list", "--porcelain"], 10_000);
  if (git.status !== 0) {
    console.error(`could not run git worktree list: ${git.out.trim()}`);
    return ExitCode.Fail;
  }
  const running = listProcesses();
  if (running === undefined) {
    console.error("could not list the running processes");
    return ExitCode.Fail;
  }
  try {
    assertStressCheckout({ root: ROOT, mainRoot: mainWorktreeOf(git.out), dataDir: paths.dataDir, originalDataDir: paths.originalDataDir, running, records: readRecords(stateRoot) });
  } catch (error) {
    console.error(`stress:app refused: ${error instanceof Error ? error.message : String(error)}`);
    return ExitCode.Fail;
  }
  const commands = planCommands(flags);
  if (flags.stop) {
    say(`stopping "${flags.name}" only`);
    return runSync(commands.stop, STOP_TIMEOUT_MS).status === 0 ? ExitCode.Pass : ExitCode.Fail;
  }
  for (const line of planText({ flags, root: ROOT, stateDir: paths.stateDir, dataDir: paths.dataDir })) say(line);
  const checked = runSync(commands.check, 60_000);
  if (checked.status !== 0) {
    console.error(`isolation check failed: ${checked.out.trim()}`);
    return ExitCode.Fail;
  }
  if (flags.dryRun) {
    const dry = runSync(commands.start, 120_000);
    console.log(dry.out.trim());
    return dry.status === 0 ? ExitCode.Pass : ExitCode.Fail;
  }

  const runDir = join(os.tmpdir(), `agent-harness-stress-app-${flags.name}-${Date.now()}`);
  mkdirSync(runDir, { recursive: true });
  const startLog = join(runDir, "desktop-parallel.log");
  const lock = await acquireStressLock({ timeoutMs: LOCK_TIMEOUT_MS }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    return undefined;
  });
  if (lock === undefined) return ExitCode.Stale;

  let interrupted = false;
  let stopped = false;
  const stopInstance = (): void => {
    if (stopped || flags.keep) return;
    stopped = true;
    const out = runSync(commands.stop, STOP_TIMEOUT_MS);
    say(`stop (this instance only): exit ${out.status}`);
    for (const line of out.out.trim().split(/\r?\n/)) if (line !== "") say(`  ${line}`);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {
    interrupted = true;
    say(`${signal}: stopping`);
  });

  let exit: number = ExitCode.Pass;
  let stale: string | null = null;
  const verdicts: BudgetLine[] = [];
  const samples: Record<ProcessClass, RssSample[]> = { host: [], webview: [], shell: [], other: [] };
  const lowered = new Set<number>();
  let probes = INITIAL_PROBE_STATE;
  let tail: HostLogTail | undefined;
  let digest: HostLogDigest | undefined;
  try {
    say(`starting through DesktopParallel (log ${startLog}); the first Rust build can take many minutes`);
    const fd = openSync(startLog, "a");
    const child = spawn(commands.start[0]!, commands.start.slice(1), { cwd: ROOT, stdio: ["ignore", fd, fd], windowsHide: true });
    const exited = new Promise<number>((done) => child.once("exit", (code) => done(code ?? 1)));
    const deadline = Date.now() + flags.readyTimeoutMin * 60_000;
    let code: number | null = null;
    while (code === null && Date.now() < deadline && !interrupted) {
      code = await Promise.race([exited, Bun.sleep(5000).then(() => null)]);
      if (code === null) say("waiting: the window process of the instance");
    }
    if (code === null) {
      child.kill();
      if (!interrupted) {
        stale = "ready";
        console.error(`${STALE_PREFIX} ready (no window in ${flags.readyTimeoutMin} min; see ${startLog})`);
      }
    } else if (code !== 0) throw new Error(`DesktopParallel start failed with exit ${code}; see ${startLog}`);
    if (stale === null && !interrupted) {
      const record = existsSync(paths.runFile) ? (JSON.parse(readFileSync(paths.runFile, "utf8")) as RunRecord) : undefined;
      if (record === undefined) throw new Error(`no run record at ${paths.runFile}`);
      say(`ready: pid ${record.pid}, data ${record.dataDir}`);
      say(`driver door: ${existsSync(join(record.dataDir, ...DRIVER_DOOR_PARTS)) ? "present (not read)" : "absent"}; driving load through it is a pending live gate`);
      tail = new HostLogTail(record.hostLog, { sinceMs: Date.now() });
      const end = Date.now() + flags.durationS * 1000;
      let nextProbe = 0;
      while (Date.now() < end && !interrupted) {
        const now = listProcesses();
        if (now === undefined) throw new Error("could not list the running processes");
        const mine = niceTargets(now, record);
        if (mine.length === 0 && !now.some((one) => one.id === record.pid)) throw new Error("the instance ended while it was sampled");
        if (flags.nice) for (const one of mine) if (!lowered.has(one.id) && lowerPriority(one.id)) lowered.add(one.id);
        const mb = new Map<number, number>();
        await Promise.all(mine.map(async (one) => { const value = await sampleRssMb(one.id); if (value !== undefined) mb.set(one.id, value); }));
        const sums = sumByClass(mine, mb);
        for (const cls of PROCESS_CLASSES) samples[cls].push({ atMs: Date.now(), mb: sums[cls] });
        if (flags.uia && Date.now() >= nextProbe) {
          nextProbe = Date.now() + flags.probeEveryS * 1000;
          const shell = mine.find((one) => classifyProcess(one) === ProcessClass.Shell);
          probes = recordProbe(probes, shell === undefined ? { ok: false, ms: 0, error: "no window process" } : await probeWindow(shell.id, flags.name));
          say(`probe: ${probes.consecutive === 0 ? "ok" : `failed (${probes.consecutive} in a row)`}`);
          if (probes.consecutive >= PROBE_FAILURES_FOR_VERDICT) break;
        }
        tail.poll();
        say(`tick: ${PROCESS_CLASSES.map((cls) => `${cls}=${sums[cls].toFixed(0)}MB`).join(" ")} processes=${mine.length} lowered=${lowered.size}`);
        await Bun.sleep(flags.sampleEveryS * 1000);
      }
      tail.poll();
      digest = tail.digest();
    }
  } catch (error) {
    console.error(`stress:app: ${error instanceof Error ? error.message : String(error)}`);
    exit = ExitCode.Fail;
  } finally {
    stopInstance();
    lock.release();
  }

  const byClass = Object.fromEntries(PROCESS_CLASSES.map((cls) => [cls, summarizeClass(samples[cls])])) as Record<ProcessClass, ClassSummary>;
  for (const cls of PROCESS_CLASSES) say(`rss ${cls}: samples=${byClass[cls].samples} max=${byClass[cls].maxMb.toFixed(0)} MB last=${byClass[cls].lastMb.toFixed(0)} MB slope=${byClass[cls].slopeMbPerHour.toFixed(1)} MB/h`);
  if (byClass.webview.samples > 0 || stale === null) verdicts.push(...budgetLines(byClass));
  const probe = probeVerdict(probes);
  verdicts.push({ name: "uia probe", verdict: flags.uia ? probe.verdict : Verdict.Skip, text: flags.uia ? probe.text : "off" });
  for (const line of verdicts) say(`${line.verdict} ${line.name}: ${line.text}`);
  say(`nice: ${lowered.size} processes lowered`);
  if (digest !== undefined) for (const line of formatDigest(digest)) say(line);
  const resultPath = join(runDir, "result.json");
  writeFileSync(resultPath, JSON.stringify({ name: flags.name, stale, interrupted, nicedProcesses: lowered.size, rss: byClass, probes: { ...probes, latencies: stats(probes.latencies) }, verdicts, hostLog: digest ?? null }, null, 2));
  say(`result ${resultPath}`);
  if (interrupted) return ExitCode.Interrupt;
  if (stale !== null) return ExitCode.Stale;
  if (verdicts.some((line) => line.verdict === Verdict.Fail)) return ExitCode.Fail;
  return exit;
}

if (import.meta.main) process.exit(await main());
