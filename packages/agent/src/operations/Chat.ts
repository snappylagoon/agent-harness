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
  factExtraction,
  memoryRecall,
  memoryResolve,
  summarize,
  title,
  turnSummary,
} from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { selectionKnobs } from "@agent-harness/core/generation/Selection";
import type { AiTextSelection } from "@agent-harness/core/generation/Selection";
import { classify, decide } from "@agent-harness/core/operations/index";
import type { AiOperationInput } from "@agent-harness/core/operations/Inputs";
import type { SelectableSkill, SelectableTool } from "@agent-harness/core/operations/Catalog";
import type { KeptFact } from "@agent-harness/core/operations/Recall";
import type { ExecutorAnswer, ExecutorCall, ExecutorMap, IOperationExecutor } from "./Executor";
import type { HistoryItem } from "./History";

/**
 * The chat executor: the text model that answers an operation's `chat` entry. It is the one place that turns what `runOperation`
 * hands an executor (the model, the resolved prompt, the typed options, the input, the history) into the call of the core
 * operation (`title`, `catalogSelect`, ...). An aspect chooses its input; it never calls a model itself.
 *
 * The history reaches the side call only, in the operation's own words: titles already given, the facts already known, the
 * set already loaded. With no history the call is what it always was.
 */

/** What every input may add: the call's own arguments (`targetTokens`, `language`, ...) and a node's own guidance, which win over the settings'. */
export type InputExtras = { readonly extra?: Readonly<Record<string, unknown>>; readonly guidance?: string };

/** What each operation is given: the aspect's choice of input. */
export type TitleInput = InputExtras & { readonly messages: readonly AiMessage[]; readonly about: string };
export type SessionSummaryInput = InputExtras & { readonly input: AiOperationInput };
export type TurnSummaryInput = InputExtras & { readonly messages: readonly AiMessage[] };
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
/** The permission check: a `decide` of the call's question, with the tool and the shape of its input (what earlier verdicts are matched on). */
export type PermissionCheckInput = DecideInput & { readonly tool: string; readonly shape: string };
export type ClassifyInput = InputExtras & { readonly text: string | readonly AiMessage[]; readonly labels: readonly string[]; readonly fallback: string | null };

type Runner = (address: string, input: never, options: Record<string, unknown>, history: readonly HistoryItem[]) => Promise<unknown>;

const NEWLINE = String.fromCharCode(10);
const lines = (history: readonly HistoryItem[], kind: string): string[] => history.filter((item) => item.kind === kind).map((item) => item.text);

/** The operations a chat executor can run, by id. */
const RUNNERS: Partial<Record<OperationId, Runner>> = {
  [OPERATIONS["title.generate"].id]: (address, input: TitleInput, options, history) => {
    const before = history.map((item) => `${item.kind}: ${item.text}`);
    const about = before.length === 0 ? input.about : [input.about, `Already on record (do not repeat it):\n${before.join("\n")}`].filter((part) => part !== "").join("\n\n");
    return title(address, input.messages, { ...options, about });
  },
  [OPERATIONS["summaries.session"].id]: (address, input: SessionSummaryInput, options) => summarize(address, input.input, options),
  [OPERATIONS["summaries.turn"].id]: (address, input: TurnSummaryInput, options) => turnSummary(address, input.messages, options),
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
  // the permission check reads the decide prompt (the table names it); earlier verdicts for the tool and shape are told to this call only
  [OPERATIONS["permission.check"].id]: (address, input: PermissionCheckInput, options, history) => {
    const question = permissionQuestionText(input.question, history);
    return decide(address, question, { ...options, context: input.context });
  },
  [OPERATIONS["decisions.classify"].id]: (address, input: ClassifyInput, options) =>
    classify(address, input.text as AiOperationInput, { ...options, labels: input.labels, fallback: input.fallback }),
};

/** What the chat executor needs from where it is built. */
export type ChatExecutorDeps = {
  readonly client: IAiGenerator;
  readonly caller: AiCaller | null;
  readonly redact: ((text: string) => string) | null;
};

/** The generation knobs the entry's `request` sets: only what was set, so the operation applies the table's defaults itself. */
function knobsOf(call: ExecutorCall<unknown>): Record<string, unknown> {
  const request = "request" in call.executor && call.executor.request !== undefined ? call.executor.request : {};
  return selectionKnobs({ ...request, kind: "text" } as AiTextSelection);
}

/** The chat executor over `deps`. */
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
      // the call's own arguments, then a node's own guidance: they win over the settings'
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

/** The executors by endpoint for a side call: `chat` over `deps`, then what a caller adds (a test's fake decider). */
export function chatExecutors(deps: ChatExecutorDeps, more: ExecutorMap = {}): ExecutorMap {
  return { [ENDPOINT_KINDS.Chat]: chatExecutor(deps), ...more };
}

/** The permission check's question: the call's own, with the earlier verdicts for this tool and shape told to this call only (both the chat and the decision executor ask it). */
export function permissionQuestionText(question: string, history: readonly HistoryItem[]): string {
  const earlier = lines(history, "verdict");
  const told = ["Earlier verdicts for this tool and input shape (for context, not binding):", ...earlier].join(NEWLINE);
  return earlier.length === 0 ? question : [question, told].join(NEWLINE);
}
