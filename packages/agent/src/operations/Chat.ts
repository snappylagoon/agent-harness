import {
  type AiCaller,
  type AiCallError,
  AiErrorCode,
  type IAiGenerator,
  isAiCallError,
  type AiMessage,
  ENDPOINT_KINDS,
  OPERATIONS,
  type OperationId,
  catalogSelect,
  classify,
  commitSummary,
  decide,
  factExtraction,
  memoryRecall,
  memoryResolve,
  summarize,
  title,
  turnSummary,
} from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import { aiCallError } from "@agent-harness/core/Authoring";
import { selectionKnobs } from "@agent-harness/core/Authoring";
import type { AiTextSelection } from "@agent-harness/core/Authoring";
import type { AiOperationInput } from "@agent-harness/core/Authoring";
import type { SelectableSkill, SelectableTool } from "@agent-harness/core/Authoring";
import type { FactRuleOptions, KeptFact } from "@agent-harness/core/Authoring";
import type { ExecutorAnswer, ExecutorCall, ExecutorMap, IOperationExecutor } from "./Executor";
import type { HistoryItem } from "./History";


export type InputExtras = { readonly extra?: Readonly<Record<string, unknown>>; readonly guidance?: string };

export type TitleInput = InputExtras & { readonly messages: readonly AiMessage[]; readonly about: string };
export type SessionSummaryInput = InputExtras & { readonly input: AiOperationInput };
export type TurnSummaryInput = InputExtras & {
  readonly messages: readonly AiMessage[];
  readonly previousSummary?: string | null;
  readonly memories?: FactRuleOptions | null;
};
export type CommitSummaryInput = InputExtras & { readonly diff: string };
export type CatalogueInput = InputExtras & {
  readonly incoming: string;
  readonly tools: readonly SelectableTool[];
  readonly skills: readonly SelectableSkill[];
  readonly loaded: readonly string[];
  readonly recent: readonly string[];
};
export type ExtractInput = InputExtras & { readonly messages: readonly AiMessage[]; readonly known: readonly string[] };
export type RecallInput = InputExtras & { readonly incoming: string; readonly candidates: readonly KeptFact[] };
export type ResolveInput = InputExtras & { readonly statement: string; readonly facts: readonly KeptFact[] };
export type DecideInput = InputExtras & { readonly question: string; readonly context: readonly AiMessage[] };
export type PermissionCheckInput = DecideInput & { readonly tool: string; readonly shape: string };
export type ClassifyInput = InputExtras & { readonly text: string | readonly AiMessage[]; readonly labels: readonly string[]; readonly fallback: string | null };

type Runner = (address: string, input: never, options: Record<string, unknown>, history: readonly HistoryItem[]) => Promise<unknown>;

const NEWLINE = String.fromCharCode(10);
const lines = (history: readonly HistoryItem[], kind: string): string[] => history.filter((item) => item.kind === kind).map((item) => item.text);

const RUNNERS: Partial<Record<OperationId, Runner>> = {
  [OPERATIONS["title.generate"].id]: (address, input: TitleInput, options, history) => {
    const before = history.map((item) => `${item.kind}: ${item.text}`);
    const about = before.length === 0 ? input.about : [input.about, `Already on record (do not repeat it):\n${before.join("\n")}`].filter((part) => part !== "").join("\n\n");
    return title(address, input.messages, { ...options, about });
  },
  [OPERATIONS["summaries.session"].id]: (address, input: SessionSummaryInput, options) => summarize(address, input.input, options),
  [OPERATIONS["summaries.turn"].id]: (address, input: TurnSummaryInput, options) =>
    turnSummary(address, input.messages, {
      ...options,
      previousSummary: input.previousSummary ?? null,
      memories: input.memories ?? null,
    }),
  [OPERATIONS["compaction.context"].id]: (address, input: SessionSummaryInput, options) => summarize(address, input.input, options),
  [OPERATIONS["summaries.commit"].id]: (address, input: CommitSummaryInput, options) => commitSummary(address, input.diff, options),
  [OPERATIONS["catalogue.select"].id]: (address, input: CatalogueInput, options, history) =>
    catalogSelect(address, input.incoming, {
      ...options,
      tools: input.tools,
      skills: input.skills,
      loaded: [...input.loaded, ...lines(history, "loaded")],
      recent: input.recent,
    }),
  [OPERATIONS["memory.extract"].id]: (address, input: ExtractInput, options, history) => {
    const already = options["known"];
    return factExtraction(address, input.messages, {
      ...options,
      known: [...(Array.isArray(already) ? already : []), ...input.known, ...lines(history, "fact")],
    });
  },
  [OPERATIONS["memory.recall"].id]: (address, input: RecallInput, options) => memoryRecall(address, input.incoming, input.candidates, options),
  [OPERATIONS["memory.resolve"].id]: (address, input: ResolveInput, options) => memoryResolve(address, input.statement, input.facts, options),
  [OPERATIONS["decisions.decide"].id]: (address, input: DecideInput, options) => decide(address, input.question, { ...options, context: input.context }),
  [OPERATIONS["permission.check"].id]: (address, input: PermissionCheckInput, options, history) => {
    const question = permissionQuestionText(input.question, history);
    return decide(address, question, { ...options, context: input.context });
  },
  [OPERATIONS["decisions.classify"].id]: (address, input: ClassifyInput, options) =>
    classify(address, input.text as AiOperationInput, { ...options, labels: input.labels, fallback: input.fallback }),
};

export type ChatExecutorDeps = {
  readonly client: IAiGenerator;
  readonly caller: AiCaller | null;
  readonly redact: ((text: string) => string) | null;
};

function knobsOf(call: ExecutorCall<unknown>): Record<string, unknown> {
  const request = "request" in call.executor && call.executor.request !== undefined ? call.executor.request : {};
  return selectionKnobs({ ...request, kind: "text" } as AiTextSelection);
}

export function chatExecutor(deps: ChatExecutorDeps): IOperationExecutor<never, unknown> {
  return {
    async run(call: ExecutorCall<never>): Promise<ExecutorAnswer<unknown> | AiCallError> {
      const runner = RUNNERS[call.operation];
      if (runner === undefined) {
        return aiCallError({
          kind: AiCallErrorKind.Request,
          code: AiErrorCode.InvalidRequest,
          message: `the chat executor does not run ${call.operation}`,
          retryable: false,
        });
      }
      const options: Record<string, unknown> = { ...call.options };
      if (call.prompt.guidance !== undefined && options["guidance"] === undefined) {
        options["guidance"] = call.prompt.guidance;
      }
      Object.assign(options, (call.input as InputExtras).extra);
      const own = (call.input as InputExtras).guidance;
      if (typeof own === "string" && own !== "") {
        options["guidance"] = own;
      }
      const result = (await runner(
        call.model,
        call.input,
        {
          ...options,
          client: deps.client,
          caller: deps.caller,
          redact: deps.redact,
          prompt: call.prompt.text,
          stop: call.signal,
          settings: knobsOf(call),
        },
        call.history,
      )) as { usage: ExecutorAnswer<unknown>["usage"] } | AiCallError;
      if (isAiCallError(result)) {
        return result;
      }
      return { value: result, usage: result.usage };
    },
  };
}

export function chatExecutors(deps: ChatExecutorDeps, more: ExecutorMap = {}): ExecutorMap {
  return { [ENDPOINT_KINDS.Chat]: chatExecutor(deps), ...more };
}

export function permissionQuestionText(question: string, history: readonly HistoryItem[]): string {
  const earlier = lines(history, "verdict");
  const told = ["Earlier verdicts for this tool and input shape (for context, not binding):", ...earlier].join(NEWLINE);
  return earlier.length === 0 ? question : [question, told].join(NEWLINE);
}
