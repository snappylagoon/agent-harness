import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_MAX_CONCURRENT_STARTS, DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE, DEFAULT_MAX_MODEL_STREAMS, DEFAULT_MAX_RUNNING_DELEGATES } from "@agent-harness/agent";
import { STRESS_ENV_LIMITS } from "@agent-harness/plugin-providers/Stress";

import { firstFailure, worstOutcome } from "./Budgets";
import { OrchRow, orchRecordOf, orchVerdicts } from "./Orch";
import { PersonaName } from "./Persona";
import { type RampArgs, type RampDeps, type RampOutcome, EXIT_BUDGET_FAIL, EXIT_INTERRUPTED, EXIT_PASS, EXIT_STALE, buildPlan, gitHead, saveStepResult } from "./Ramp";
import { machineFacts, writeReport } from "./Report";
import type { StressResult } from "./Stress";
import { Level } from "./Ui";

export const DesktopRampStop = { Complete: "complete", Stale: "stale", HostDead: "host_dead", Interrupted: "interrupted", WallLimit: "wall_limit" } as const;
export type DesktopRampStop = (typeof DesktopRampStop)[keyof typeof DesktopRampStop];
export const DesktopAssessment = { Pass: "pass", Warn: "warn", Fail: "fail", Unmeasured: "unmeasured" } as const;

/** Source defaults, not observations of a running host. This mode refuses profile/env limit overrides. */
export function desktopRampConfiguration(env: NodeJS.ProcessEnv = process.env) {
  if (env[STRESS_ENV_LIMITS]) throw new Error(`--desktop-mock requires ${STRESS_ENV_LIMITS} to be unset`);
  const profile = "stress-mock";
  const profileOptions = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", "config", "profiles", profile, "plugins.yaml"), "utf8")) as { plugins: { id: string; options?: Record<string, unknown> }[] };
  if (profileOptions.plugins.some((p) => p.options?.limits !== undefined)) throw new Error("--desktop-mock profile must not override limits");
  return {
    profile,
    profileOptions,
    limitsSource: "agent source defaults; stress profile and environment overrides absent",
    limits: { modelStreams: DEFAULT_MAX_MODEL_STREAMS, runningDelegates: DEFAULT_MAX_RUNNING_DELEGATES, maxConcurrentStarts: DEFAULT_MAX_CONCURRENT_STARTS, maxLiveSubagentsPerTree: DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE },
  };
}

/** Completion is independent of budget responsiveness. Missing timing never counts as a responsiveness pass. */
export function desktopRampRecord(n: number, result: StressResult, budgets: RampDeps["budgets"]) {
  const verdicts = orchVerdicts(result, budgets, n);
  const record = orchRecordOf(n, result, verdicts);
  const completionRows: readonly string[] = [...Object.values(OrchRow), "crash", "unexpected_errors", "stale"];
  const completionFailures = verdicts.filter((v) => completionRows.includes(v.id) && v.outcome === Level.Fail).map((v) => v.id);
  const responsivenessRows = verdicts.filter((v) => !completionRows.includes(v.id));
  const timing = result.metrics.hostLog;
  const observed = responsivenessRows.some((v) => v.id.endsWith("_ms") && Number.isFinite(v.value));
  const responsiveness = firstFailure(responsivenessRows) !== null ? DesktopAssessment.Fail : !observed || responsivenessRows.length === 0 ? DesktopAssessment.Unmeasured : worstOutcome(responsivenessRows) === Level.Warn ? DesktopAssessment.Warn : DesktopAssessment.Pass;
  const orch = result.personas.find((p) => p.name === PersonaName.Orch);
  return {
    n,
    completion: result.ok && completionFailures.length === 0 && result.stale === null ? DesktopAssessment.Pass : DesktopAssessment.Fail,
    completionFailures,
    responsiveness,
    responsivenessRows,
    childrenSeen: record.childrenSeen,
    childrenDone: record.childrenDone,
    timing: {
      orchWallMs: orch && orch.stats.orchWallMs > 0 ? orch.stats.orchWallMs : null,
      elapsedS: result.elapsedS,
      loopLag: timing?.loopLag.count ? timing.loopLag : null,
      leaseWait: timing?.leaseWait.count ? timing.leaseWait : null,
      operations: result.metrics.ops,
      childStartupMs: null,
      desktopSwapRecoveryMs: null,
    },
    verdicts,
  };
}

/** Fixed matrix, one attempt per rung. Budget/completion failures do not hide later rungs; unsafe host state stops it. */
export async function runDesktopRamp(args: RampArgs, deps: RampDeps): Promise<RampOutcome> {
  const configuration = desktopRampConfiguration();
  const now = deps.now ?? Date.now;
  const started = now();
  const rawDir = deps.rawDir ?? join(import.meta.dir, "..", "..", "work", "stress", `${args.name}-${new Date(started).toISOString().replace(/[:.]/g, "-")}`);
  const records: ReturnType<typeof desktopRampRecord>[] = [];
  const staleSteps: string[] = [];
  let stoppedBy: DesktopRampStop = DesktopRampStop.Complete;
  const steps = buildPlan(args).flatMap((p) => p.steps);
  deps.log(`desktop mock: profile=${configuration.profile} limits=${JSON.stringify(configuration.limits)}`);
  for (const step of steps) {
    if (deps.signal?.aborted) { stoppedBy = DesktopRampStop.Interrupted; break; }
    if (now() - started >= args.wallMinutes * 60_000) { stoppedBy = DesktopRampStop.WallLimit; break; }
    deps.log(`desktop mock: N=${step.n} elapsed=${Math.round((now() - started) / 1000)}s`);
    const result = await deps.run({ ...step.args, ...(deps.signal === undefined ? {} : { signal: deps.signal }), log: deps.log });
    saveStepResult(rawDir, `R13-N${step.n}-${records.length}`, result);
    const record = desktopRampRecord(step.n, result, deps.budgets);
    records.push(record);
    deps.log(`desktop mock: N=${step.n} completion=${record.completion} responsiveness=${record.responsiveness} wall=${record.timing.orchWallMs ?? "unmeasured"}ms`);
    if (result.stale !== null) {
      staleSteps.push(`R13 N=${step.n}: ${result.stale}`);
      deps.log(`STALE: ${staleSteps.at(-1)}`);
      stoppedBy = DesktopRampStop.Stale;
      break;
    }
    if (!result.hostStopped) { stoppedBy = DesktopRampStop.HostDead; break; }
  }
  if (deps.signal?.aborted && stoppedBy === DesktopRampStop.Complete) stoppedBy = DesktopRampStop.Interrupted;
  const notRun = steps.filter((s) => !records.some((r) => r.n === s.n)).map((s) => s.n);
  const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
  const command = `bun run stress:ramp --desktop-mock --step-duration ${args.stepDurationS} --wall-minutes ${args.wallMinutes} --seed ${quote(args.seed)} --name ${quote(args.name)} --budgets ${quote(args.budgetsPath)}`;
  const summary = { args, configuration, commit: deps.commit ?? gitHead(), worktree: deps.worktree ?? join(import.meta.dir, "..", ".."), machine: machineFacts(), command, budgets: deps.budgets, stoppedBy, notRun, staleSteps, records };
  const markdown = [
    "Status: Desktop-limit mock fixture runner; measured results only when executed.", "", `# Desktop mock ramp: ${args.name}`, "",
    `Profile: ${configuration.profile}. Source defaults: ${JSON.stringify(configuration.limits)}.`,
    `Raw evidence: ${join(rawDir, "report.json")}.`,
    `Commit: ${summary.commit}. Seed: ${args.seed}. Stopped by: ${stoppedBy}. Unrun children counts: ${notRun.join(", ") || "none"}.`, "",
    "| Children | Completion | Responsiveness | Children done/seen | Orchestrator wall ms |", "| --- | --- | --- | --- | --- |",
    ...records.map((r) => `| ${r.n} | ${r.completion} | ${r.responsiveness} | ${r.childrenDone}/${r.childrenSeen} | ${r.timing.orchWallMs ?? "unmeasured"} |`), "",
    "Responsiveness uses the existing orchestrator budgets and warning promotions. No timing data means unmeasured. Raw JSON includes budget rows, operation timings, loop lag and lease wait when available.",
    "Per-child startup and desktop-swap recovery are unavailable in this runner. Completion does not prove process independence or survival across desktop swaps.", "", "```sh", command, "```", "",
  ].join("\n");
  const written = writeReport({ ...(args.reportDir === undefined ? {} : { dir: args.reportDir }), name: args.name, markdown, raw: { dir: rawDir, report: summary } });
  const failed = records.some((r) => r.completion === DesktopAssessment.Fail || r.responsiveness === DesktopAssessment.Fail);
  const exitCode = stoppedBy === DesktopRampStop.Stale ? EXIT_STALE : stoppedBy === DesktopRampStop.Interrupted ? EXIT_INTERRUPTED : stoppedBy !== DesktopRampStop.Complete || failed ? EXIT_BUDGET_FAIL : EXIT_PASS;
  return { ...written, exitCode, staleSteps };
}
