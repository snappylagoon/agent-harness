/**
 * The session side of the run record: what an `operation.*` event leaves behind, and what a person's action leaves.
 *
 *     recordOperationRun(scope, run, attempts, at)   the one persister: the run and its attempts, the projection the run makes
 *                                                    (`JournalProjection.ts`), and one usage-ledger row per attempt
 *     recordPersonRun(uow, init)                     a person's action (a rename, a manual compaction, an edited fact) as a
 *                                                    run: `decidedBy: person`, no attempt, `supersedesRunId` the run it replaces
 *     operationHistoryOf(uow)                        the `IOperationHistory` a run reads: its own recent runs, bounded
 *
 * **The usage ledger.** Every attempt writes one `session_message_usage` row, whatever its endpoint and however it ended: its
 * purpose is the operation's id (`operationPurpose`), the turn's own calls keep `turn` (`TURN_PURPOSE`). A run outside a turn (a
 * manual action, the embedder's judge) has no turn: its ledger rows are keyed by the run's id. `memory_embedding` (the embedder's
 * call to the host's search model) is NOT an operation: it is infrastructure of the search index, with no aspect, no run and no
 * settings, so it keeps its own purpose (`EMBEDDING_PURPOSE`) and is the one ledger purpose that is neither `turn` nor an operation.
 *
 * Idempotent: a run id recorded before is left as it is (an event delivered twice writes nothing the second time).
 */

import type { IOperationHistory, HistoryItem } from "@agent-harness/agent";
import type { AiUsage } from "@agent-harness/core/generation/index";
import { OPERATIONS, type OperationId } from "@agent-harness/core";
import { DEFAULT_OPERATION_RETENTION_DAYS, OperationDecidedBy, OperationRunStatus, OperationTrigger, newRunId, operationPurpose } from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun, OperationUsage } from "@agent-harness/core/operations/Run";
import { projectRun } from "./JournalProjection";
import type { ProjectionScope } from "./JournalProjection";
import { newSessionOperationRun } from "./records/OperationRun";
import type { SessionOperationRun } from "./records/OperationRun";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import { newJournalPolicy } from "./JournalPolicy";
import { SummaryTrigger } from "./records/Summary";
import type { SessionEnv } from "./services/Support";
import { offeringPricesOf, recordUsage } from "./Usage";

/** The session of the tenant's own spend: the embedder's calls and the judge's runs belong to no session. */
export const NO_SESSION = "00000000-0000-0000-0000-000000000000";

/** An attempt's usage as the ledger counts it: `prompt_tokens` is the whole prompt, so the cache's share comes out of it. */
export function aiUsageOf(usage: OperationUsage): AiUsage {
  const cacheRead = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const cacheWrite = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
  return {
    inputTokens: Math.max(usage.prompt_tokens - cacheRead - cacheWrite, 0),
    outputTokens: usage.completion_tokens,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    units: [],
  };
}

/** The ledger's id of a run's attempt: unique, and stable so a second delivery finds it. */
export function attemptMessageId(runId: string, n: number): string {
  return `${runId}:${n}`;
}

/** The run and the attempt a ledger row's message id names (`attemptMessageId`), or null for a message id that is not one. */
export function attemptRefOf(messageId: string): { readonly runId: string; readonly n: number } | null {
  const cut = messageId.lastIndexOf(":");
  const n = Number(messageId.slice(cut + 1));
  return cut <= 0 || !Number.isInteger(n) ? null : { runId: messageId.slice(0, cut), n };
}

/** One ledger row for `attempt`: purpose the operation's id, the turn the run was in (its own id when it was in none). */
async function recordAttemptUsage(scope: ProjectionScope, run: OperationRun, attempt: OperationAttempt, at: Date): Promise<void> {
  await recordUsage(scope.uow, {
    tenant: run.tenant,
    sessionId: run.sessionId,
    turnId: run.turnId ?? run.id,
    messageId: attemptMessageId(run.id, attempt.n),
    purpose: operationPurpose(run.operation),
    step: attempt.n,
    node: null,
    address: attempt.model,
    stopReason: attempt.status,
    usage: aiUsageOf(attempt.usage),
    at,
    latencyMs: attempt.latencyMs,
    offering: scope.offering === null ? null : await scope.offering(attempt.model),
  });
}

/**
 * Keep a run: its projection first (the title, the memories, a summary: it returns the ids it made, which the run records as
 * `refs`), then the run and its attempts, then a ledger row per attempt. False, and nothing written, when the run was recorded
 * before.
 */
export async function recordOperationRun(scope: ProjectionScope, run: OperationRun, attempts: readonly OperationAttempt[], at: Date): Promise<boolean> {
  if ((await scope.uow.operationRuns.get(run.id)) !== null) {
    return false;
  }
  const refs = await projectRun(scope, run);
  const keep = (scope.operationRetention ?? DEFAULT_OPERATION_RETENTION_DAYS) > 0;
  const kept = keep ? attempts : attempts.map((attempt) => ({ ...attempt, features: null }));
  await scope.uow.operationRuns.insertRun({ ...run, refs: { ...run.refs, ...refs } }, kept);
  for (const attempt of attempts) {
    await recordAttemptUsage(scope, run, attempt, at);
  }
  return true;
}

/**
 * The scope of a run that belongs to a tenant and no session (the embedder's judge): nothing of a session to project (its policy keeps
 * nothing), the host's screen and prices for what it does write (the run, its attempts, their ledger rows).
 */
export function tenantScope(env: SessionEnv, tenant: string): ProjectionScope {
  return {
    uow: env.uow,
    policy: newJournalPolicy(),
    sessionId: NO_SESSION,
    turnId: "",
    tenant,
    agentRef: "",
    sessionType: "",
    ownerId: "",
    teamRef: null,
    embeddingModel: null,
    screen: env.screen ?? null,
    offering: offeringPricesOf(env.client),
    summaryTrigger: SummaryTrigger.Tokens,
    operationRetention: env.operationRetention,
  };
}

/** The instant before which attempt features are purged, for a retention in days. */
export function featuresCutoff(now: Date, retentionDays: number = DEFAULT_OPERATION_RETENTION_DAYS): Date {
  return new Date(now.getTime() - retentionDays * 86_400_000);
}

/**
 * The housekeeping call: set `features` to null on attempts of runs started before the retention cutoff, keeping the rows.
 * No periodic cleanup exists in the sessions package, so the host calls this (start-up or a schedule). Returns the rows changed.
 */
export async function purgeOperationFeatures(uow: ISessionUnitOfWork, now: Date, retentionDays: number = DEFAULT_OPERATION_RETENTION_DAYS): Promise<number> {
  return await uow.operationRuns.purgeOperationFeatures(featuresCutoff(now, retentionDays));
}

/** What a person's action records. */
export type PersonRunInit = {
  readonly tenant: string;
  readonly sessionId: string;
  readonly timelineId: string;
  readonly turnId?: string | null;
  readonly operation: OperationId;
  /** What the person made (the title, the edited fact, the summary), typed as the operation's result. */
  readonly result: unknown;
  readonly refs?: Readonly<Record<string, unknown>>;
  /** The run this one replaces (the title run, the fact's run, the last summary's run); null when nothing did. */
  readonly supersedesRunId?: string | null;
  readonly at: Date;
  readonly trigger?: OperationTrigger;
};

/**
 * A person's action as a run: `decided_by: person`, status `ok`, no attempt (no model was called, so nothing is charged). The
 * history of an aspect is one query whoever made what it holds.
 */
export function newPersonRun(init: PersonRunInit): SessionOperationRun {
  return newSessionOperationRun({
    id: newRunId(),
    tenant: init.tenant,
    sessionId: init.sessionId,
    timelineId: init.timelineId,
    aspect: OPERATIONS[init.operation].aspect,
    operation: init.operation,
    trigger: init.trigger ?? OperationTrigger.Manual,
    status: OperationRunStatus.Ok,
    settingsDigest: "",
    inputDigest: "",
    startedAt: init.at,
    turnId: init.turnId ?? null,
    result: init.result,
    refs: { ...(init.refs ?? {}) },
    supersedesRunId: init.supersedesRunId ?? null,
    decidedBy: OperationDecidedBy.Person,
    finishedAt: init.at,
  });
}

/**
 * `newPersonRun`, stored in the caller's unit. The caller writes the current-state row (the title, the fact) itself and gives this
 * run's id to it where the row names one (`title_run_id`). A run that needs a projection (a summary) goes through the journal instead
 * (`SessionJournal.recordRun`).
 */
export async function recordPersonRun(uow: ISessionUnitOfWork, init: PersonRunInit): Promise<SessionOperationRun> {
  const run = newPersonRun(init);
  await uow.operationRuns.insertRun(run, []);
  return run;
}

/** The most recent run of `operation` in the session that `matches`, or null: what a person's action supersedes. */
export async function latestRunOf(
  uow: ISessionUnitOfWork,
  sessionId: string,
  operation: OperationId,
  matches: (run: SessionOperationRun) => boolean = () => true,
): Promise<SessionOperationRun | null> {
  const runs = await uow.operationRuns.recent({ sessionId, aspect: OPERATIONS[operation].aspect, operation, limit: 50 });
  // a run another one replaced is never the latest, even when both carry the same start time
  const replaced = new Set(runs.map((run) => run.supersedesRunId).filter((id): id is string => id !== null));
  return runs.find((run) => run.status === OperationRunStatus.Ok && !replaced.has(run.id) && matches(run)) ?? null;
}

/** What one kind of operation says of a stored run, as a thing it found before: its words, for the next call to read. */
const HISTORY_TEXT: Partial<Record<OperationId, { readonly kind: string; readonly text: (result: Record<string, unknown>, run: SessionOperationRun) => string | null }>> = {
  [OPERATIONS["title.generate"].id]: { kind: "title", text: (result) => (typeof result["text"] === "string" ? result["text"] : null) },
  [OPERATIONS["memory.extract"].id]: {
    kind: "fact",
    text: (result) => (Array.isArray(result["items"]) ? (result["items"] as { text?: unknown }[]).map((item) => String(item.text ?? "")).filter((text) => text !== "").join("\n") : null),
  },
  [OPERATIONS["summaries.session"].id]: { kind: "summary", text: (result) => (typeof result["text"] === "string" ? result["text"] : null) },
  [OPERATIONS["summaries.turn"].id]: { kind: "summary", text: (result) => (typeof result["text"] === "string" ? result["text"] : null) },
  [OPERATIONS["catalogue.select"].id]: {
    kind: "loaded",
    text: (result) => [...((result["skills"] as string[] | undefined) ?? []), ...(((result["tools"] as { name: string }[] | undefined) ?? []).map((tool) => tool.name))].join(", ") || null,
  },
  [OPERATIONS["permission.check"].id]: { kind: "verdict", text: (_result, run) => (typeof run.refs["tool"] === "string" ? `${run.refs["tool"]}: ${run.status}` : null) },
};

/**
 * The history a run reads: the session's recent runs of the same operation, newest first, as `HistoryItem`s. The reader asks the
 * repository for no more than `limit` runs; `runOperation` bounds the text on top (`boundedHistory`). Runs that made nothing (a
 * skip, a failure) and operations that read no history give none.
 */
export function operationHistoryOf(uow: ISessionUnitOfWork): IOperationHistory {
  return {
    async recent(query): Promise<readonly HistoryItem[]> {
      const operation = query.operation as OperationId;
      const spec = OPERATIONS[operation];
      const reads = HISTORY_TEXT[operation];
      if (spec === undefined || reads === undefined || query.limit <= 0) {
        return [];
      }
      const runs = await uow.operationRuns.recent({ sessionId: query.sessionId, aspect: spec.aspect, operation, limit: query.limit });
      const items: HistoryItem[] = [];
      for (const run of runs) {
        if (run.status !== OperationRunStatus.Ok || run.timelineId !== query.timelineId) {
          continue;
        }
        const result = typeof run.result === "object" && run.result !== null ? (run.result as Record<string, unknown>) : {};
        const text = reads.text(result, run);
        if (text !== null && text !== "") {
          items.push({ kind: reads.kind, text, runId: run.id });
        }
      }
      return items.slice(0, query.limit);
    },
  };
}
