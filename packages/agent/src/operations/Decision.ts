import type { DecisionsRequest, DecisionsResult } from "@agent-harness/openrouter";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import {
  type AiCallError,
  AiErrorCode,
  QuestionKind,
  choiceQuestion,
  decisionsRequest,
  noulQuestion,
  readAnswer,
  type DecisionQuestion,
  type DecisionValue,
  type DecisionHow,
  type DecisionJsonMode,
  type DecisionCallOptions,
  type DecisionsOutcome,
  isAiCallError,
  ENDPOINT_KINDS,
  OPERATIONS,
  conversationOf,
  type OperationId,
} from "@agent-harness/core";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { AiUsage } from "@agent-harness/core/generation/index";
import type { ExecutorAnswer, ExecutorCall, ExecutorMap, IOperationExecutor } from "./Executor";
import { permissionQuestionText } from "./Chat";
import { extractionExecutors } from "./Extractions";
import { rerankExecutor } from "./Rerank";
import type { IReranker } from "./Rerank";
import type { ClassifyInput, DecideInput, PermissionCheckInput, ResolveInput } from "./Chat";


export type IDecider = {
  decide(request: DecisionsRequest, signal?: AbortSignal, options?: DecisionCallOptions): Promise<DecisionsOutcome | AiCallError>;
};

export type DecisionExecutorDeps = {
  readonly client: IDecider;
  readonly redact: ((text: string) => string) | null;
};

const { Noul, Choice } = QuestionKind;
const YES = "yes";
const NO = "no";
const RESOLVE_LABELS = ["same", "updates", "contradicts", "different"] as const;

function failure(code: AiErrorCode, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

function usageOf(result: DecisionsResult): AiUsage {
  return {
    inputTokens: result.usage.input_tokens,
    outputTokens: result.usage.output_tokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    units: [],
  };
}

type Asked = {
  readonly questions: Readonly<Record<string, DecisionQuestion>>;
  readonly state: DecisionsRequest["state"];
  readonly features: Readonly<Record<string, unknown>>;
  readonly value: (readings: Readonly<Record<string, DecisionValue>>, base: ValueBase) => unknown;
};

type ValueBase = { readonly usage: AiUsage; readonly address: string };

function stateOf(context: readonly unknown[] | undefined, redact: ((text: string) => string) | null): string {
  if (context === undefined || context.length === 0) {
    return "(no further context)";
  }
  const read = conversationOf(context as never, { redact });
  return isAiCallError(read) ? "(no further context)" : read.text;
}

const clean = (text: string, redact: ((text: string) => string) | null): string => (redact === null ? text : redact(text));

function yesNo(text: string, kind: QuestionKind | undefined): DecisionQuestion | AiCallError {
  if (kind === undefined || kind === Noul) {
    return noulQuestion(text);
  }
  if (kind === Choice) {
    return choiceQuestion(text, [YES, NO]);
  }
  return failure(AiErrorCode.InvalidRequest, `a yes or no is not asked as a ${kind} question`);
}

function yesOf(reading: DecisionValue | undefined): boolean | null {
  if (reading?.kind === Noul) {
    return reading.value;
  }
  if (reading?.kind === Choice) {
    return reading.label === YES ? true : reading.label === NO ? false : null;
  }
  return null;
}

function decideAsked(input: DecideInput, kind: QuestionKind | undefined, question: string, redact: ((text: string) => string) | null): Asked | AiCallError {
  const text = clean(question, redact);
  const asked = yesNo(text, kind);
  if (isAiCallError(asked)) {
    return asked;
  }
  return {
    questions: { answer: asked },
    state: stateOf(input.context, redact),
    features: { kind: asked.kind, question: text },
    value: (readings, base) => {
      const yes = yesOf(readings["answer"]);
      return yes === null ? failure(AiErrorCode.InvalidOutput, "the decision model did not give a clear yes or no") : { yes, reason: "", ...base, caller: null };
    },
  };
}

function classifyAsked(input: ClassifyInput, kind: QuestionKind | undefined, redact: ((text: string) => string) | null): Asked | AiCallError {
  if (kind !== undefined && kind !== Choice) {
    return failure(AiErrorCode.InvalidRequest, `a classification is not asked as a ${kind} question`);
  }
  if (input.labels.length < 2) {
    return failure(AiErrorCode.InvalidRequest, "a classification by a decision model needs at least two labels");
  }
  const text = typeof input.text === "string" ? input.text : stateOf(input.text, redact);
  const guidance = input.guidance === undefined ? "" : ` ${clean(input.guidance, redact)}`;
  const question = choiceQuestion(`Which label fits the text?${guidance}`, input.labels);
  return {
    questions: { answer: question },
    state: clean(text, redact),
    features: { kind: Choice, labels: input.labels },
    value: (readings, base) => {
      const reading = readings["answer"];
      return reading?.kind === Choice ? { label: reading.label, reason: "", ...base, caller: null } : failure(AiErrorCode.InvalidOutput, "no label was chosen");
    },
  };
}

function resolveAsked(input: ResolveInput, redact: ((text: string) => string) | null): Asked | AiCallError {
  if (input.facts.length === 0) {
    return failure(AiErrorCode.InvalidRequest, "there are no facts to compare");
  }
  const statement = clean(input.statement, redact);
  const questions = Object.fromEntries(
    input.facts.map(([id, kind, text]) => [
      id,
      choiceQuestion(`The new statement is the state. Does it say the same as, update, or contradict this kept ${kind}, or is it a different fact? Kept: ${clean(text, redact)}`, RESOLVE_LABELS),
    ]),
  );
  return {
    questions,
    state: statement,
    features: { kind: Choice, labels: RESOLVE_LABELS, facts: input.facts.map(([id]) => id) },
    value: (readings, base) => {
      const by = (verdict: string): string[] =>
        input.facts.filter(([id]) => {
          const reading = readings[id];
          return reading?.kind === Choice && reading.label === verdict;
        }).map(([id]) => id);
      return { same: by("same"), updates: by("updates"), contradicts: by("contradicts"), ...base, caller: null };
    },
  };
}

function askedFor(call: ExecutorCall<unknown>, redact: ((text: string) => string) | null): Asked | AiCallError {
  const kind = "request" in call.executor ? (call.executor.request as { question?: QuestionKind } | undefined)?.question : undefined;
  const operation: OperationId = call.operation;
  if (operation === OPERATIONS["decisions.decide"].id) {
    const input = call.input as DecideInput;
    return decideAsked(input, kind, input.question, redact);
  }
  if (operation === OPERATIONS["permission.check"].id) {
    const input = call.input as PermissionCheckInput;
    return decideAsked(input, kind, permissionQuestionText(input.question, call.history), redact);
  }
  if (operation === OPERATIONS["decisions.classify"].id) {
    return classifyAsked(call.input as ClassifyInput, kind, redact);
  }
  if (operation === OPERATIONS["memory.resolve"].id) {
    return resolveAsked(call.input as ResolveInput, redact);
  }
  return failure(AiErrorCode.InvalidRequest, `the decision executor does not run ${operation}`);
}

function emulation(how: DecisionHow | undefined, model: string): Record<string, string> {
  return how === undefined ? { via: "native" } : { via: how.mode, parse: how.parse, emulated_by: model };
}

export function decisionExecutor(deps: DecisionExecutorDeps): IOperationExecutor<never, unknown> {
  return {
    async run(call: ExecutorCall<never>): Promise<ExecutorAnswer<unknown> | AiCallError> {
      const asked = askedFor(call as ExecutorCall<unknown>, deps.redact);
      if (isAiCallError(asked)) {
        return asked;
      }
      const provider = "provider" in call.executor ? call.executor.provider : undefined;
      const request: DecisionsRequest = {
        ...decisionsRequest({ model: call.model, state: asked.state, questions: asked.questions }),
        ...(provider === undefined ? {} : { provider: provider as DecisionsRequest["provider"] }),
      };
      const jsonMode = "request" in call.executor ? (call.executor.request as { json_mode?: DecisionJsonMode } | undefined)?.json_mode : undefined;
      const result = await (jsonMode === undefined ? deps.client.decide(request, call.signal) : deps.client.decide(request, call.signal, { jsonMode }));
      if (isAiCallError(result)) {
        return result;
      }
      const readings: Record<string, DecisionValue> = {};
      for (const [id, question] of Object.entries(asked.questions)) {
        const read = readAnswer(question, result.answers[id]);
        if (read.status === "refusal") {
          return failure(AiErrorCode.InvalidOutput, `the decision model refused the question '${id}'`);
        }
        if (read.status === "invalid") {
          return failure(AiErrorCode.InvalidOutput, `the decision model's answer to '${id}' was not usable: ${read.reason}`);
        }
        readings[id] = read.answer;
      }
      const confidences = Object.values(readings).map((reading) => reading.confidence);
      const usage = usageOf(result);
      const value = asked.value(readings, { usage, address: call.model });
      if (isAiCallError(value as AiCallError)) {
        return value as AiCallError;
      }
      return {
        value,
        confidence: Math.min(...confidences),
        provider: result.provider ?? null,
        generationId: result.id ?? null,
        usage,
        ...(result.usage.cost === undefined ? {} : { cost: result.usage.cost }),
        features: { ...asked.features, ...emulation(result.how, call.model), answers: readings },
      };
    },
  };
}

export function decisionExecutors(deps: { readonly client: unknown; readonly redact: ((text: string) => string) | null }): ExecutorMap {
  const client = deps.client as Partial<IDecider & IReranker>;
  return {
    ...(typeof client.decide === "function" ? { [ENDPOINT_KINDS.Decision]: decisionExecutor({ client: client as IDecider, redact: deps.redact }) } : {}),
    ...(typeof client.rerank === "function" ? { [ENDPOINT_KINDS.Rerank]: rerankExecutor({ client: client as IReranker, redact: deps.redact }) } : {}),
    ...extractionExecutors(deps),
  };
}
