import { WireErrorCode } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import { jsonCopy } from "../../../../packages/core/src/JsonCopy";
import { SessionActionErrorCode } from "../../../../packages/core/src/Commands";
import { ASPECTS, ASPECT_IDS, ENDPOINT_KINDS, ENDPOINT_KIND_LIST, IMPLEMENTED_ENDPOINTS, OPERATIONS, OPERATION_IDS, isOperationId } from "../../../../packages/core/src/operations/Names";
import type { AspectId, OperationId } from "../../../../packages/core/src/operations/Names";
import { OperationAttemptStatus, OperationDecidedBy, OperationRunStatus, OperationSkipReason, OperationTrigger } from "../../../../packages/core/src/operations/Run";
import { z } from "zod";

import { DEMO_INPUT_TOKENS, DEMO_OUTPUT_TOKENS } from "./Composition";
import type { DemoContext } from "./Context";
import { money } from "./Context";


type Dict = Record<string, unknown>;
type Usage = { promptTokens: number; completionTokens: number; totalTokens: number };
type AttemptOptional = { provider: string | null; confidence: number | null; errorType: string | null; costUsd: string | null; latencyMs: number | null; generationId: string | null };
type Attempt = AttemptOptional & { runId: string; n: number; endpoint: string; model: string; status: string; usage: Usage; shadow: boolean };
type RunOptional = { turnId: string | null; skipReason: string | null; supersedesRunId: string | null; finishedAt: string | null; costUsd: string | null };
export type DemoOperationRun = RunOptional & { id: string; sessionId: string; timelineId: string; aspect: string; operation: string; trigger: string; status: string; result: unknown; refs: Dict; settingsDigest: string; inputDigest: string; decidedBy: string; startedAt: string; attemptCount: number; usage: Usage; attempts: Attempt[] };

const ASPECT_TEXT: Readonly<Record<AspectId, { readonly title: string; readonly description: string }>> = {
  title: { title: "Title", description: "Names the session from what it is about." },
  memory: { title: "Memory", description: "Extracts, resolves and recalls the facts worth keeping across sessions." },
  decisions: { title: "Decisions", description: "Answers the yes or no questions and the choices among labels the agent asks of a side model." },
  permission: { title: "Permission", description: "Decides whether a tool call that would ask a person may run." },
  summaries: { title: "Summaries", description: "The model, prompt and budget that summarise the conversation: the session summary a compaction keeps, and optionally a summary of each turn for search." },
  compaction: { title: "Compaction", description: "Decides when and how earlier history is trimmed or summarized. The summarizer's model, prompt and budget are set on Summaries." },
  catalogue: { title: "Catalogue", description: "Chooses which skills and tools of a large catalogue to load for a request." },
};

const DEMO_MODEL = "demo:fast";
const CALL_COST = 0.0004;
const jsonSchema = (schema: z.ZodType): Record<string, unknown> => {
  const { $schema: _tag, ...rest } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  return rest;
};
const plain = (value: unknown): Dict => jsonCopy(value) as Dict;

export function demoCatalogue(): Dict {
  const defaultExecutors = [{ endpoint: ENDPOINT_KINDS.Chat, model: "inherit" }];
  return {
    endpointKinds: [...ENDPOINT_KIND_LIST],
    aspects: ASPECT_IDS.map((id) => ({
      id,
      ...ASPECT_TEXT[id],
      optionsSchema: jsonSchema(ASPECTS[id].options),
      operations: OPERATION_IDS.filter((operation) => OPERATIONS[operation].aspect === id).map((operation) => {
        const spec = OPERATIONS[operation];
        return {
          id: operation,
          aspect: spec.aspect,
          operation: spec.operation,
          promptId: spec.promptId,
          endpoints: [...spec.endpoints],
          implementedEndpoints: spec.endpoints.filter((kind) => IMPLEMENTED_ENDPOINTS.includes(kind)),
          defaultExecutors,
          enabledByDefault: spec.enabled,
          inheritsAspectOptions: spec.inherits,
          defaultSettings: plain(spec.defaults),
          optionsSchema: jsonSchema(spec.optionsSchema),
          optionDefaults: plain(spec.optionDefaults),
          promptParameters: [],
        };
      }),
    })),
  };
}

const usageOf = (prompt: number, completion: number): Usage => ({ promptTokens: prompt, completionTokens: completion, totalTokens: prompt + completion });
const NO_USAGE = usageOf(0, 0);

const RUNNABLE: readonly OperationId[] = [OPERATIONS["title.generate"].id, OPERATIONS["summaries.session"].id];

export type DemoOperations = {
  readonly script: Script;
  runsOf(sessionId: string): DemoOperationRun[];
  all(): DemoOperationRun[];
};

export function createOperations(context: DemoContext): DemoOperations {
  const runs = new Map<string, DemoOperationRun[]>();
  const compacted = new Map<string, number>();

  const attemptOf = (runId: string, n: number, over: Partial<Attempt>): Attempt => ({
    runId,
    n,
    endpoint: ENDPOINT_KINDS.Chat,
    model: DEMO_MODEL,
    provider: "demo",
    status: OperationAttemptStatus.Ok,
    confidence: null,
    errorType: null,
    usage: usageOf(120, 24),
    costUsd: money(CALL_COST),
    latencyMs: 380,
    generationId: `gen-${runId}-${n}`,
    shadow: false,
    ...over,
  });

  const record = (session: { id: string; activeTimelineId: string }, spec: { operation: OperationId; trigger?: string; status?: string; result?: unknown; decidedBy?: string; attempts?: Attempt[] } & { skipReason?: string | null; turnId?: string | null }): DemoOperationRun => {
    const id = context.nextId("run");
    const entry = OPERATIONS[spec.operation];
    const attempts = (spec.attempts ?? []).map((one) => ({ ...one, runId: id, generationId: one.generationId === null ? null : `gen-${id}-${one.n}` }));
    const priced = attempts.filter((one) => one.costUsd !== null);
    const run: DemoOperationRun = {
      id,
      sessionId: session.id,
      timelineId: session.activeTimelineId,
      turnId: spec.turnId ?? null,
      aspect: entry.aspect,
      operation: entry.operation,
      trigger: spec.trigger ?? OperationTrigger.Manual,
      status: spec.status ?? OperationRunStatus.Ok,
      skipReason: spec.skipReason ?? null,
      result: spec.result ?? null,
      refs: {},
      supersedesRunId: null,
      settingsDigest: "demo",
      inputDigest: "demo",
      decidedBy: spec.decidedBy ?? OperationDecidedBy.Executor,
      startedAt: context.now(),
      finishedAt: context.now(),
      attemptCount: attempts.length,
      usage: usageOf(attempts.reduce((sum, one) => sum + one.usage.promptTokens, 0), attempts.reduce((sum, one) => sum + one.usage.completionTokens, 0)),
      costUsd: priced.length === attempts.length ? money(priced.reduce((sum, one) => sum + Number(one.costUsd), 0)) : null,
      attempts,
    };
    runs.set(session.id, [run, ...(runs.get(session.id) ?? [])]);
    return run;
  };

  const runsOf = (sessionId: string): DemoOperationRun[] => {
    if (!runs.has(sessionId)) {
      const session = context.sessionOf(sessionId);
      runs.set(sessionId, []);
      record(session, { operation: OPERATIONS["title.generate"].id, trigger: OperationTrigger.Afterwards, status: OperationRunStatus.Skipped, skipReason: OperationSkipReason.Disabled });
      record(session, { operation: OPERATIONS["memory.resolve"].id, trigger: OperationTrigger.Afterwards, result: { outcome: "new" }, attempts: [attemptOf("", 1, { endpoint: ENDPOINT_KINDS.Decision, model: "decision:resolve", provider: null, confidence: 0.93, usage: usageOf(60, 8), costUsd: "0.00001" })] });
      record(session, {
        operation: OPERATIONS["permission.check"].id,
        trigger: OperationTrigger.Turn,
        status: OperationRunStatus.Escalated,
        result: { label: "unsure" },
        attempts: [attemptOf("", 1, { status: OperationAttemptStatus.LowConfidence, confidence: 0.4 }), attemptOf("", 2, { model: "demo:careful", status: OperationAttemptStatus.Failed, errorType: "timeout", usage: NO_USAGE, costUsd: null, latencyMs: null, generationId: null })],
      });
    }
    return runs.get(sessionId)!;
  };

  const detail = (run: DemoOperationRun): DemoOperationRun => run;
  const summary = ({ attempts: _attempts, ...rest }: DemoOperationRun): Omit<DemoOperationRun, "attempts"> => rest;
  const endedTurns = (sessionId: string): number => {
    const session = context.sessionOf(sessionId);
    return context.timelineTurns(session.id, session.activeTimelineId).filter((turn) => turn.ended).length;
  };

  const script: Script = {
    "operations.catalogue": () => demoCatalogue() as never,
    "sessions.operations.list": (params) => {
      const rows = runsOf(params.sessionId).filter(
        (run) => (params.aspect === undefined || run.aspect === params.aspect) && (params.operation === undefined || `${run.aspect}.${run.operation}` === params.operation) && (params.status === undefined || run.status === params.status) && (params.turnId === undefined || run.turnId === params.turnId),
      );
      const from = params.cursor === undefined ? 0 : Number(params.cursor);
      if (!Number.isInteger(from) || from < 0) {
        throw fail(WireErrorCode.InvalidCursor, "the cursor is not one this list gave");
      }
      const limit = params.limit ?? 50;
      const items = rows.slice(from, from + limit).map(summary);
      return { items, nextCursor: from + limit < rows.length ? String(from + limit) : null } as never;
    },
    "sessions.operations.get": (params) => {
      const run = runsOf(params.sessionId).find((one) => one.id === params.runId);
      if (run === undefined) {
        throw fail("operation_run_not_found", `no run ${params.runId} in this session`);
      }
      return detail(run) as never;
    },
    "sessions.operations.run": (params) => {
      const session = context.sessionOf(params.sessionId);
      if (!isOperationId(params.operation)) {
        throw fail(SessionActionErrorCode.UnknownOperation, `${params.operation} is not an operation`);
      }
      if (!RUNNABLE.includes(params.operation)) {
        throw fail(SessionActionErrorCode.OperationNotRunnable, `${params.operation} runs inside a turn: a person cannot start it by hand`);
      }
      if ([...context.turns.values()].some((turn) => turn.sessionId === session.id && !turn.ended)) {
        throw fail(SessionActionErrorCode.Busy, "a turn of this session is running or waiting: run it when the turn has ended");
      }
      runsOf(session.id);
      if (params.operation === OPERATIONS["title.generate"].id) {
        const own = params.input?.title?.trim();
        const first = context.timelineTurns(session.id, session.activeTimelineId)[0];
        if ((own === undefined || own === "") && first === undefined) {
          throw fail(SessionActionErrorCode.NothingToRun, "this session has no turn yet: there is nothing to title it from");
        }
        const text = own === undefined || own === "" ? first!.userText.split(/\s+/).slice(0, 6).join(" ") : own;
        session.title = text;
        session.updatedAt = context.now();
        const run = record(session, { operation: params.operation, result: { text }, decidedBy: own === undefined || own === "" ? OperationDecidedBy.Executor : OperationDecidedBy.Person, attempts: own === undefined || own === "" ? [attemptOf("", 1, { usage: usageOf(80, 12) })] : [] });
        return { run: detail(run), result: run.result } as never;
      }
      const ended = endedTurns(session.id);
      if (ended === 0 || compacted.get(session.id) === ended) {
        throw fail(SessionActionErrorCode.NothingToRun, "there is nothing to summarise yet: the model is shown no earlier turns, or only a summary");
      }
      compacted.set(session.id, ended);
      const before = ended * (DEMO_INPUT_TOKENS + DEMO_OUTPUT_TOKENS);
      const result = { text: "A summary of the conversation so far.", tokensBefore: before, tokensAfter: Math.max(200, Math.round(before / 4)), replacedMessages: ended * 2 };
      const run = record(session, { operation: params.operation, result, attempts: [attemptOf("", 1, { usage: usageOf(before, 200) })] });
      const head = context.timelineTurns(session.id, session.activeTimelineId).filter((turn) => turn.ended).at(-1);
      if (head !== undefined) {
        const revision = runsOf(session.id).filter((one) => `${one.aspect}.${one.operation}` === OPERATIONS["summaries.session"].id).length;
        head.separators.push({
          kind: "compacted",
          summaryId: `${session.id}-summary-${revision}`,
          revision,
          turnsCovered: ended,
          tokensBefore: result.tokensBefore,
          tokensAfter: result.tokensAfter,
          trigger: "manual",
          placement: "after",
        });
      }
      return { run: detail(run), result } as never;
    },
  };

  return { script, runsOf, all: () => [...runs.values()].flat() };
}
