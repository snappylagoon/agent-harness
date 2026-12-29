
import type { IOperationHistory, HistoryItem } from "@agent-harness/agent";
import type { AiUsage } from "@agent-harness/core/Authoring";
import { ENDPOINT_KINDS, OPERATIONS, OperationAttemptStatus, type OperationId } from "@agent-harness/core";
import { DEFAULT_OPERATION_RETENTION_DAYS, OperationDecidedBy, OperationRunStatus, OperationTrigger, newRunId, operationPurpose } from "@agent-harness/core/Authoring";
import type { OperationAttempt, OperationRun, OperationUsage } from "@agent-harness/core/Authoring";
import { projectRun } from "./JournalProjection";
import type { ProjectionScope } from "./JournalProjection";
import { newSessionOperationRun } from "./records/OperationRun";
import type { SessionOperationRun } from "./records/OperationRun";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import { newJournalPolicy } from "./JournalPolicy";
import { SummaryTrigger } from "./records/Summary";
import type { SessionEnv } from "./services/Support";
import { NO_SESSION } from "./NoSession";
import { offeringPricesOf, recordUsage, sidePrice } from "./Usage";

export { NO_SESSION };

export function aiUsageOf(usage: OperationUsage): AiUsage {
  const cacheRead = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const cacheWrite = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
  return {
    inputTokens: Math.max(usage.prompt_tokens - cacheRead - cacheWrite, 0),
    outputTokens: usage.completion_tokens,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    units: [],
    ...(usage.cost === undefined ? {} : { cost: usage.cost }),
  };
}

export function attemptMessageId(runId: string, n: number): string {
  return `${runId}:${n}`;
}

export function attemptRefOf(messageId: string): { readonly runId: string; readonly n: number } | null {
  const cut = messageId.lastIndexOf(":");
  const n = Number(messageId.slice(cut + 1));
  return cut <= 0 || !Number.isInteger(n) ? null : { runId: messageId.slice(0, cut), n };
}

export async function recordAttemptUsage(scope: Pick<ProjectionScope, "uow" | "offering">, run: OperationRun, attempt: OperationAttempt, at: Date): Promise<void> {
  const usage = aiUsageOf(attempt.usage);
  const offering = scope.offering === null ? null : await scope.offering(attempt.model);
  // A stale calibration made no call, so there is nothing a reranker could have billed.
  const unitBilled = attempt.endpoint === ENDPOINT_KINDS.Rerank && attempt.status !== OperationAttemptStatus.StaleCalibration;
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
    usage,
    at,
    latencyMs: attempt.latencyMs,
    offering,
    priced: sidePrice(usage, offering, at, unitBilled),
  });
}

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

export function featuresCutoff(now: Date, retentionDays: number = DEFAULT_OPERATION_RETENTION_DAYS): Date {
  return new Date(now.getTime() - retentionDays * 86_400_000);
}

export async function purgeOperationFeatures(uow: ISessionUnitOfWork, now: Date, retentionDays: number = DEFAULT_OPERATION_RETENTION_DAYS): Promise<number> {
  return await uow.operationRuns.purgeOperationFeatures(featuresCutoff(now, retentionDays));
}

export type PersonRunInit = {
  readonly tenant: string;
  readonly sessionId: string;
  readonly timelineId: string;
  readonly turnId?: string | null;
  readonly operation: OperationId;
  readonly result: unknown;
  readonly refs?: Readonly<Record<string, unknown>>;
  readonly supersedesRunId?: string | null;
  readonly at: Date;
  readonly trigger?: OperationTrigger;
};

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

export async function recordPersonRun(uow: ISessionUnitOfWork, init: PersonRunInit): Promise<SessionOperationRun> {
  const run = newPersonRun(init);
  await uow.operationRuns.insertRun(run, []);
  return run;
}

export async function latestRunOf(
  uow: ISessionUnitOfWork,
  sessionId: string,
  operation: OperationId,
  matches: (run: SessionOperationRun) => boolean = () => true,
): Promise<SessionOperationRun | null> {
  const runs = await uow.operationRuns.recent({ sessionId, aspect: OPERATIONS[operation].aspect, operation, limit: 50 });
  const replaced = new Set(runs.map((run) => run.supersedesRunId).filter((id): id is string => id !== null));
  return runs.find((run) => run.status === OperationRunStatus.Ok && !replaced.has(run.id) && matches(run)) ?? null;
}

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
