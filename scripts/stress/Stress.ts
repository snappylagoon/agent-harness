// `bun run stress`: the breadth runner (docs/STRESS.md). One isolated host with the mock model, personas for a duration, a metrics summary.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

import { HostLogKind } from "@agent-harness/core/HostLog";
import { ORCH_AGENT_FILES } from "./Agents";
import { createDriver } from "./Driver";
import { MetricsCollector } from "./Metrics";
import type { MetricsSummary } from "./Metrics";
import { REPO_SIZE_SMALL, makeRepoFixture } from "./Fixtures";
import type { RepoFixture } from "./Fixtures";
import { DEFAULT_PERSONA_OPTIONS, ORCH_ANSWERER_POLLS, ORCH_CHILD_TIMEOUT_MS, PersonaName, parsePersonaTable, runPersona, totalStats } from "./Persona";
import type { PersonaReport, PersonaRow, PersonaStats, PersonaWorld } from "./Persona";
import { seedTranscriptSessions } from "./Seed";
import { STRESS_PROFILE, acquireStressLock, startStressHost } from "./Spawn";
import type { StressHost, StressLock } from "./Spawn";
import { startUi } from "./Ui";
import type { UiHandle, UiResult } from "./Ui";

export const STALE_PREFIX = "STALE:";
export const DEFAULT_DURATION_S = 30;
export const DEFAULT_LOCK_TIMEOUT_MS = 120_000;
export const PROGRESS_EVERY_MS = 10_000;
/** The messages of one seeded transcript by default; the ramp value is 10000. */
export const DEFAULT_TRANSCRIPT_MESSAGES = 1000;
export const DEFAULT_TRANSCRIPT_SESSIONS = 2;
const DRAIN_TIMEOUT_MS = 30_000;
const HARD_TIMEOUT_SLACK_MS = 180_000;
/** An orch run waits for the lead turn and then for the children, each up to the persona timeout, past the duration. */
const ORCH_WAIT_SLACK_MS = 2 * ORCH_CHILD_TIMEOUT_MS;

/** The steps of one run, in order; the hard timeout names the one that did not end. */
export const RunStep = { Lock: "lock", Host: "host", Health: "health", Personas: "personas", Drain: "drain", Stop: "stop" } as const;
export type RunStep = (typeof RunStep)[keyof typeof RunStep];

export type StressArgs = {
  readonly sessions: number;
  readonly personas: string | undefined;
  readonly durationS: number;
  readonly seed: string;
  readonly profile: string;
  /** Reader: messages in each seeded session. */
  readonly transcriptMessages: number;
  /** Reader: seeded sessions. */
  readonly transcriptSessions: number;
  /** Gitter: files in the repo fixture. */
  readonly repoFiles: number;
  /** Browser pages of the optional UI probes (0 = off). */
  readonly ui: number;
  /** Orch: sub-agents the lead starts (0: the script default). */
  readonly children: number;
};

const USAGE =
  "usage: bun run stress [--sessions N] [--personas typist=2,spammer=1,fanout=1,answerer=1,reader=1,tabber=1,gitter=1,churner=1] [--duration S] [--seed X] [--profile NAME] [--transcript-messages N] [--transcript-sessions N] [--repo-files N] [--ui K] [--children N]";
const FLAGS = ["sessions", "personas", "duration", "seed", "profile", "transcript-messages", "transcript-sessions", "repo-files", "ui", "children"];

/** Parses the command line. Throws a message with the usage on a bad flag or value. */
export function parseArgs(argv: readonly string[]): StressArgs {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    const inline = flag.indexOf("=");
    const key = flag.startsWith("--") ? (inline < 0 ? flag.slice(2) : flag.slice(2, inline)) : "";
    if (!FLAGS.includes(key)) throw new Error(`unknown argument "${flag}"\n${USAGE}`);
    const value = inline < 0 ? argv[(i += 1)] : flag.slice(inline + 1);
    if (value === undefined || value === "") throw new Error(`missing value for --${key}\n${USAGE}`);
    values.set(key, value);
  }
  const whole = (key: string, fallback: number, min: number): number => {
    const raw = values.get(key);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min) throw new Error(`--${key} must be a whole number of at least ${min}\n${USAGE}`);
    return n;
  };
  return { sessions: whole("sessions", 1, 0), personas: values.get("personas"), durationS: whole("duration", DEFAULT_DURATION_S, 1), seed: values.get("seed") ?? "1", profile: values.get("profile") ?? STRESS_PROFILE,
    transcriptMessages: whole("transcript-messages", DEFAULT_TRANSCRIPT_MESSAGES, 1),
    transcriptSessions: whole("transcript-sessions", DEFAULT_TRANSCRIPT_SESSIONS, 1),
    repoFiles: whole("repo-files", REPO_SIZE_SMALL, 1),
    ui: whole("ui", 0, 0),
    children: whole("children", 0, 0),
  };
}

/** The persona table of a run: `--sessions` is the typist count; `--personas` rows replace the rows of the same name. */
export function personaRowsOf(args: Pick<StressArgs, "sessions" | "personas" | "children">): PersonaRow[] {
  const rows = new Map<PersonaName, PersonaRow>();
  rows.set(PersonaName.Typist, { name: PersonaName.Typist, count: args.sessions, options: DEFAULT_PERSONA_OPTIONS.typist });
  for (const row of parsePersonaTable(args.personas ?? "", { orch: { children: args.children }, ...(/(^|,)\s*orch\s*=/.test(args.personas ?? "") ? { answerer: { answerChecks: false, maxPolls: ORCH_ANSWERER_POLLS } } : {}) })) rows.set(row.name, row);
  return [...rows.values()].filter((row) => row.count > 0);
}

export type StressRunOptions = StressArgs & {
  readonly lockPath?: string;
  readonly lockTimeoutMs?: number;
  readonly progressEveryMs?: number;
  /** Replaces the think time of every persona (tests). */
  readonly think?: { readonly minMs: number; readonly maxMs: number };
  /** The CLI sets it: on the hard timeout it cleans up and exits the process. */
  readonly exitOnStale?: boolean;
  readonly signal?: AbortSignal;
  readonly log?: (line: string) => void;
};

export type StressResult = {
  readonly ok: boolean;
  readonly stale: string | null;
  readonly resultPath: string;
  readonly args: StressArgs;
  readonly personas: readonly { readonly id: string; readonly name: string; readonly final: string; readonly cycles: number; readonly stats: PersonaStats }[];
  readonly totals: PersonaStats;
  readonly metrics: MetricsSummary;
  readonly elapsedS: number;
  readonly hostPid: number | null;
  readonly hostStopped: boolean;
  /** The UI probe report, or `{ skipped: true, reason }`; null when `--ui` is 0. */
  readonly ui: UiResult | null;
  /** The host log lines that explain a break (loop lag and stall, lease, git queue, SQL busy, slow transactions and requests, memory, crash). Kept for the raw report; not written to `result.json`. */
  readonly hostLogEvidence?: readonly string[];
};

const elapsed = (start: number): number => Math.round((Date.now() - start) / 100) / 10;

/** One stress run. Always stops the host it started and releases the lock, also on failure or abort. */
export async function runStress(options: StressRunOptions): Promise<StressResult> {
  const log = options.log ?? ((line: string) => console.error(line));
  const started = Date.now();
  const runDir = mkdtempSync(join(os.tmpdir(), "agent-harness-stress-run-"));
  mkdirSync(runDir, { recursive: true });
  const resultPath = join(runDir, "result.json");
  const stop = new AbortController();
  options.signal?.addEventListener("abort", () => stop.abort(), { once: true });
  let step: RunStep = RunStep.Lock;
  let stale: string | null = null;
  let lock: StressLock | undefined;
  let host: StressHost | undefined;
  let hostStopped = false;
  let ui: UiHandle | undefined;
  let uiResult: UiResult | null = options.ui > 0 ? { skipped: true, reason: "the run ended before the probes started" } : null;

  const stopUi = async (): Promise<void> => {
    if (ui === undefined) return;
    const handle = ui;
    ui = undefined;
    try {
      uiResult = await handle.stop();
    } catch (error) {
      log(`stress: stopping the ui probes failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  let repo: RepoFixture | undefined;
  let world: PersonaWorld = { transcriptSessionIds: [], repoPaths: [] };

  const cleanup = async (): Promise<void> => {
    await stopUi();
    if (host !== undefined && !hostStopped) {
      try {
        await host.stop();
        hostStopped = true;
      } catch (error) {
        log(`stress: stopping the host failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await repo?.dispose().catch((error: unknown) => log(`stress: removing the repo fixture failed: ${error instanceof Error ? error.message : String(error)}`));
    lock?.release();
  };

  const orchWaitMs = personaRowsOf(options).some((row) => row.name === PersonaName.Orch) ? ORCH_WAIT_SLACK_MS : 0;
  const hardMs = options.durationS * 1000 + (options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS) + HARD_TIMEOUT_SLACK_MS + orchWaitMs;
  const hard = setTimeout(() => {
    stale = step;
    log(`${STALE_PREFIX} ${step}`);
    stop.abort();
    if (options.exitOnStale === true) void cleanup().finally(() => process.exit(2));
  }, hardMs);

  let reports: PersonaReport[] = [];
  let failed = false;
  let metricsOut: MetricsSummary = new MetricsCollector().summary();
  let hostLogEvidence: readonly string[] = [];
  try {
    log(`stress: waiting for the run lock`);
    lock = await acquireStressLock({ timeoutMs: options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS, log, ...(options.lockPath === undefined ? {} : { path: options.lockPath }) });
    step = RunStep.Host;
    log(`stress: starting the host (profile ${options.profile}, mock model, below-normal priority)`);
    const names = new Set(personaRowsOf(options).map((row) => row.name));
    if (names.has(PersonaName.Gitter)) {
      repo = await makeRepoFixture({ files: options.repoFiles, log });
      world = { ...world, repoPaths: [repo.path] };
    }
    host = await startStressHost({
      id: `run${process.pid}`,
      profile: options.profile,
      ...(names.has(PersonaName.Orch) ? { agentFiles: ORCH_AGENT_FILES } : {}),
      ...(names.has(PersonaName.Reader)
        ? {
            prepare: async (dirs) => {
              log(`stress: seeding ${options.transcriptSessions} sessions of about ${options.transcriptMessages} messages`);
              const seeded = await seedTranscriptSessions({ dataDir: dirs.data, sessions: options.transcriptSessions, messages: options.transcriptMessages });
              world = { ...world, transcriptSessionIds: seeded.sessionIds };
            },
          }
        : {}),
    });
    log(`stress: host pid ${host.pid} on port ${host.port}, data ${host.dataDir}`);
    step = RunStep.Health;
    const collector = new MetricsCollector({ hostLogPath: host.hostLogPath, pid: host.pid });
    const driver = createDriver({ url: host.url, token: host.token, metrics: collector, log });
    await driver.waitHealthy();
    collector.start();
    if (options.ui > 0) {
      const started = await startUi({ hostUrl: host.url, token: host.token, pages: options.ui, shotDir: runDir, log, signal: stop.signal });
      if (started.skipped) {
        log(`stress: ui probes skipped: ${started.reason}`);
        uiResult = started;
      } else ui = started;
    }
    step = RunStep.Personas;
    const rows = personaRowsOf(options);
    const plan = rows.flatMap((row) => Array.from({ length: row.count }, (_, i) => ({ id: `${row.name}-${i + 1}`, row })));
    log(`stress: ${plan.length} personas for ${options.durationS} s: ${rows.map((row) => `${row.name}=${row.count}`).join(" ")} (seed ${options.seed})`);
    const run = new AbortController();
    // The duration is the least time of the run. An orch persona is not cut off: the run ends when it has stopped (its own timeouts and the hard timeout bound the wait).
    const orchRuns: Promise<PersonaReport>[] = [];
    const timer = setTimeout(() => (orchRuns.length === 0 ? run.abort() : void Promise.all(orchRuns).then(() => run.abort())), options.durationS * 1000);
    stop.signal.addEventListener("abort", () => run.abort(), { once: true });
    const running = plan.map(({ id, row }) => {
      const persona = runPersona(id, row.name, options.think === undefined ? row.options : { ...row.options, think: options.think }, { driver, signal: run.signal, seed: options.seed, log, world });
      if (row.name === PersonaName.Orch) orchRuns.push(persona);
      return persona;
    });
    const settled = Promise.all(running);
    const progress = setInterval(() => log(`stress: t=${elapsed(started)} s, ops=${collector.summary().ops["turn_complete"]?.count ?? 0} turns completed`), options.progressEveryMs ?? PROGRESS_EVERY_MS);
    await Promise.race([settled, new Promise<void>((resolve) => run.signal.addEventListener("abort", () => resolve(), { once: true }))]);
    clearTimeout(timer);
    step = RunStep.Drain;
    log(`stress: t=${elapsed(started)} s, stopping the personas`);
    run.abort();
    const drained = await Promise.race([settled, new Promise<null>((resolve) => setTimeout(() => resolve(null), DRAIN_TIMEOUT_MS))]);
    clearInterval(progress);
    if (drained === null) {
      stale = RunStep.Drain;
      log(`${STALE_PREFIX} ${RunStep.Drain}: the personas did not end in ${DRAIN_TIMEOUT_MS} ms`);
    } else reports = drained;
    await stopUi();
    collector.stop();
    metricsOut = collector.summary();
    hostLogEvidence = (collector.hostLog?.lines ?? []).filter(isEvidenceLine);
    for (const line of collector.format()) log(line);
    await driver.close().catch(() => undefined);
  } catch (error) {
    log(`stress: failed in step ${step}: ${error instanceof Error ? error.message : String(error)}`);
    stale ??= error instanceof Error && error.message.startsWith(STALE_PREFIX) ? error.message.slice(STALE_PREFIX.length).trim() : null;
    failed = true;
  } finally {
    clearTimeout(hard);
    step = RunStep.Stop;
    await cleanup();
  }
  const finalUi = uiResult as UiResult | null;
  const totals = totalStats(reports);
  const result: StressResult = {
    ok: stale === null && !failed && totals.unexpected === 0 && (finalUi === null || finalUi.skipped || finalUi.failureScreenHits === 0),
    stale,
    resultPath,
    args: { sessions: options.sessions, personas: options.personas, durationS: options.durationS, seed: options.seed, profile: options.profile, transcriptMessages: options.transcriptMessages, transcriptSessions: options.transcriptSessions, repoFiles: options.repoFiles, ui: options.ui, children: options.children },
    personas: reports.map((r) => ({ id: r.id, name: r.name, final: r.final.state, cycles: r.final.cycles, stats: r.stats })),
    totals,
    metrics: metricsOut,
    elapsedS: elapsed(started),
    hostPid: host?.pid ?? null,
    hostStopped,
    ui: finalUi,
  };
  writeFileSync(resultPath, JSON.stringify(result, null, 2));
  log(`stress: turns completed=${totals.turnsCompleted} stale=${totals.turnsStale} unexpected errors=${totals.unexpected} tolerated=${totals.tolerated} in ${result.elapsedS} s`);
  log(`stress: result ${resultPath}`);
  return { ...result, hostLogEvidence };
}

const EVIDENCE_KINDS: readonly string[] = [HostLogKind.LoopLag, HostLogKind.LoopStall, HostLogKind.LeaseWait, HostLogKind.LeaseHeld, HostLogKind.GitQueue, HostLogKind.SqlBusy, HostLogKind.SlowTransaction, HostLogKind.SlowRequest, HostLogKind.Memory, HostLogKind.Crash];

/** True for a host log line of a kind that explains a break. */
function isEvidenceLine(raw: string): boolean {
  try {
    const kind = (JSON.parse(raw) as { kind?: unknown }).kind;
    return typeof kind === "string" && EVIDENCE_KINDS.includes(kind);
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  let args: StressArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(64);
  }
  const abort = new AbortController();
  let interrupts = 0;
  process.on("SIGINT", () => {
    interrupts += 1;
    console.error("stress: interrupted, cleaning up");
    abort.abort();
    if (interrupts > 1) process.exit(130);
  });
  const result = await runStress({ ...args, exitOnStale: true, signal: abort.signal });
  process.exit(result.stale !== null ? 2 : result.ok ? 0 : 1);
}

if (import.meta.main) await main();
