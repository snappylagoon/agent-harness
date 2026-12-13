import { AiFactsSchema, AiSummarySchema, AiTitleSchema, AiTurnSummarySchema } from "@agent-harness/core/operations/Results";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationRunStatus, OperationTrigger, newRunId, operationEventKindOf } from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import { newSessionOperationAttempt } from "@agent-harness/sessions/records/index";
import { START } from "../db/support";

/** The usage a made result carries, in the agent's terms. */
export const SPENT = { inputTokens: 7, outputTokens: 3 };

/** The results the projections read, built through the core schemas (so a test cannot drift from them). */
export const made = {
  title: (text: string, address = "ollama:m") => AiTitleSchema.parse({ usage: SPENT, address, text }),
  facts: (...items: { kind?: string; text: string; tags?: string[] }[]) =>
    AiFactsSchema.parse({ usage: SPENT, address: "ollama:m", items: items.map((item) => ({ kind: "fact", fromMessages: ["m1"], ...item })) }),
  turnSummary: (text: string) => AiTurnSummarySchema.parse({ usage: SPENT, address: "ollama:m", text, targetTokens: 50, tokens: 5, overBudget: false }),
  summary: (text: string, covers: string[]) =>
    AiSummarySchema.parse({ usage: SPENT, address: "ollama:m", text, covers, targetTokens: 50, tokens: 5, overBudget: false, keepMessages: [], skippedMessages: [], keptTokens: 0 }),
};

/** One attempt of a run on the chat endpoint, with a usage in OpenRouter's terms. */
export const attemptOf = (runId: string, n: number, init: Partial<OperationAttempt> = {}): OperationAttempt =>
  newSessionOperationAttempt({
    runId,
    n,
    endpoint: "chat",
    model: "ollama:m",
    status: OperationAttemptStatus.Ok,
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    ...init,
  });

type Where = { readonly session: { readonly id: string; readonly tenant: string }; readonly timeline: { readonly id: string }; readonly turn: { readonly id: string } };

let seq = 0;

/** The `operation.*` event of a run of `operation` in the world, as the journal receives it. */
export function runEvent(
  where: Where,
  operation: OperationId,
  result: unknown,
  init: { status?: OperationRunStatus; trigger?: OperationTrigger; refs?: Record<string, unknown>; attempts?: (runId: string) => OperationAttempt[]; id?: string } = {},
): { readonly event: never; readonly run: OperationRun; readonly attempts: OperationAttempt[] } {
  const status = init.status ?? OperationRunStatus.Ok;
  const id = init.id ?? newRunId();
  const run: OperationRun = {
    id,
    tenant: where.session.tenant,
    sessionId: where.session.id,
    timelineId: where.timeline.id,
    turnId: where.turn.id,
    aspect: OPERATIONS[operation].aspect,
    operation,
    trigger: init.trigger ?? OperationTrigger.Afterwards,
    status,
    skipReason: null,
    result: result ?? null,
    refs: init.refs ?? {},
    supersedesRunId: null,
    settingsDigest: "s",
    inputDigest: "i",
    decidedBy: "executor",
    startedAt: START,
    finishedAt: START,
  };
  const attempts = init.attempts === undefined ? [attemptOf(id, 1)] : init.attempts(id);
  seq += 1;
  const event = {
    kind: operationEventKindOf(status),
    id: `run-${seq}`,
    agentId: "a",
    turnId: where.turn.id,
    seq: 1000 + seq,
    at: START,
    node: "test",
    run,
    attempts,
    error: null,
    required: false,
  } as never;
  return { event, run, attempts };
}
