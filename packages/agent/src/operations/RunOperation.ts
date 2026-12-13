import { createHash } from "node:crypto";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import {
  type AiCallError,
  AiErrorCode,
  isAiCallError,
  ENDPOINT_KINDS,
  OPERATIONS,
  type AspectId,
  type EndpointKind,
  type OperationId,
  OperationAttemptStatus,
} from "@agent-harness/core";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { AiUsage } from "@agent-harness/core/generation/index";
import {
  OperationDecidedBy,
  OperationRunStatus,
  OperationSkipReason,
  DEFAULT_OPERATION_RETENTION_DAYS,
  newRunId,
  operationEventKindOf,
  operationPurpose,
  redactFeatures,
} from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun, OperationTrigger, OperationUsage } from "@agent-harness/core/operations/Run";
import { withSourcePrompt } from "../prompts/Source";
import type { IPromptSource } from "../prompts/Source";
import { executorModelFor, operationSettings } from "../records/Settings";
import type { CalibrationSettings, ExecutorSettings, OperationsSettings } from "../records/Settings";
import type { ExecutorAnswer, ExecutorCall, ExecutorMap, IOperationExecutor, ResolvedPrompt } from "./Executor";
import type { OperationRunEvent } from "./Emit";
import { DEFAULT_HISTORY_BOUNDS, boundedHistory } from "./History";
import type { HistoryBounds, HistoryItem, IOperationHistory } from "./History";

/**
 * `runOperation`: one run of one operation, whoever asks.
 *
 * It resolves the operation's settings (enabled, the executor chain, the prompt, the budget, the options), decides whether to
 * run at all (`disabled`, the operation's own skip rule), walks the chain, and reports the run as ONE event carrying the run
 * record and one attempt per executor tried. What it makes of the answer (a title, memories, a summary) is the caller's: it
 * reads the returned `value`, or subscribes to the event.
 *
 * The chain: an executor that errors, times out, answers an unknown label or an out-of-range confidence, or answers with a
 * confidence below its `min_confidence`, hands over to the next entry. So does a decision endpoint (not `chat`) that answers
 * without a confidence, and one whose calibration has expired (`stale_calibration`: it is not called). An entry with
 * `shadow: true` runs beside the live chain, detached and under its own short limit (`SHADOW_TIMEOUT_MS`): it is recorded after
 * the live attempts, never decides, never stalls the live path and is never counted against the budget. A decision is only ever an answer the operation accepts, from an executor that was not in shadow, with a
 * confidence in range; nothing else is a decision, and a chain that decides nothing is a failure (or, for an operation that
 * escalates, an `escalated` run: the decision goes to a person).
 *
 * The side-call token cap (the turn's `maxOperationTokens` and the operation's `budget.max_tokens`) applies only to the LLM
 * leg: an entry on the `chat` endpoint is not called once the cap is spent, while a decision model or a reranker still is.
 */

/** What an operation is, to `runOperation`: its id and the rules only it knows. */
export type OperationDefinition<I, V> = {
  readonly id: OperationId;
  /** A failed run propagates: the caller fails the turn with its error. */
  readonly required?: boolean;
  /** A chain that decides nothing goes to a person: the run ends `escalated`, not `failed` (the permission check). */
  readonly escalates?: boolean;
  /** Why this input needs no call (`not_needed`, `no_input`), or null. Evaluated after the settings' own `enabled`. */
  readonly skip?: (input: I) => OperationSkipReason | null;
  /** Whether a value is one the operation knows (a label of its set). A value it does not accept is never a decision. */
  readonly accepts?: (value: V) => boolean;
  /** What of the input goes into the run's digest (default: the input itself). Keep it free of secrets. */
  readonly digestOf?: (input: I) => unknown;
};

/** Everything a run needs from where it is called. */
export type OperationContext = {
  readonly tenant: string;
  readonly sessionId: string;
  readonly timelineId: string;
  readonly turnId: string | null;
  readonly trigger: OperationTrigger;
  /** The name the event carries: the node or the service that asked. */
  readonly node: string;
  readonly operations: OperationsSettings | undefined;
  /** The agent's main model, which an `inherit` executor falls back to. */
  readonly main: string;
  /** The executors by endpoint. Production wires `chat` only (`IMPLEMENTED_ENDPOINTS`); a test wires a fake decider. */
  readonly executors: ExecutorMap;
  readonly prompts?: IPromptSource | null;
  /** The turn's side-call allowance: its cap in tokens (null: none) and what side calls have spent so far. */
  readonly sideBudget?: { readonly cap: number | null; readonly spent: () => number };
  readonly history?: IOperationHistory;
  readonly historyBounds?: HistoryBounds;
  /** A shadow entry's own time limit, at most its entry's (default `SHADOW_TIMEOUT_MS`). */
  readonly shadowTimeoutMs?: number;
  /** The scrubber the recorded `features` pass through. */
  readonly redact?: (text: string) => string;
  /** Days an attempt keeps its `features`; 0 keeps none (default `DEFAULT_OPERATION_RETENTION_DAYS`). */
  readonly featuresRetentionDays?: number;
  /** Each attempt's time limit (default `DEFAULT_ATTEMPT_TIMEOUT_MS`). */
  readonly timeoutMs?: number;
  /** Aborted when the turn is canceled. */
  readonly signal?: AbortSignal;
  /** Reports the run: the one event. */
  readonly emit: (event: OperationRunEvent) => Promise<void>;
  readonly now?: () => Date;
  readonly newId?: () => string;
};

export const DEFAULT_ATTEMPT_TIMEOUT_MS = 60_000;

/** The most a shadow entry may take (it runs beside the live chain and is recorded as timed out past this). */
export const SHADOW_TIMEOUT_MS = 5000;

/** What `runOperation` gives back. `value` is set only when an executor decided. */
export type OperationOutcome<V> = {
  readonly run: OperationRun;
  readonly attempts: readonly OperationAttempt[];
  readonly value?: V;
  /** Why the run did not make a value, when it failed or escalated. */
  readonly error?: AiCallError;
  /** The operation is required and the run failed: the caller fails the turn with `error`. */
  readonly propagate: boolean;
};

const EMPTY_USAGE: OperationUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

/** The usage object of a call, in OpenRouter's terms. `prompt_tokens` is the whole prompt (uncached, cache read and written). */
export function operationUsageOf(usage: AiUsage | undefined, cost?: number): OperationUsage {
  if (usage === undefined) {
    return cost === undefined ? EMPTY_USAGE : { ...EMPTY_USAGE, cost };
  }
  const prompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return {
    prompt_tokens: prompt,
    completion_tokens: usage.outputTokens,
    total_tokens: prompt + usage.outputTokens,
    prompt_tokens_details: { cached_tokens: usage.cacheReadTokens, cache_write_tokens: usage.cacheWriteTokens },
    ...(cost === undefined ? {} : { cost }),
  };
}

const digest = (value: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null))
    .digest("hex")
    .slice(0, 16);

function promptVersion(text: unknown): string {
  if (text === undefined) {
    return "";
  }
  const version = typeof text === "object" && text !== null ? (text as { version?: unknown }).version : undefined;
  return typeof version === "string" || typeof version === "number" ? String(version) : digest(text);
}

/** The prompt the run uses: the setting's whole text, else the source's, else the built-in; a guidance-only setting is the guidance. */
export function resolvePrompt(id: OperationId, setting: unknown, source: IPromptSource | null | undefined): ResolvedPrompt {
  const guided = typeof setting === "object" && setting !== null && "guidance" in setting && !("template" in setting);
  const own = guided ? undefined : (setting as ResolvedPrompt["text"]);
  const { prompt } = withSourcePrompt({ prompt: own }, source, id);
  return {
    id: OPERATIONS[id].promptId,
    text: prompt,
    guidance: guided ? (setting as { guidance: string }).guidance : undefined,
    version: promptVersion(prompt),
  };
}

/** A stable digest of what decides a run's behaviour: the chain and the prompt (id and version). */
export function settingsDigestOf(chain: readonly ExecutorSettings[], prompt: ResolvedPrompt): string {
  return digest({
    chain: chain.map((entry) => [entry.endpoint, entry.model, entry.min_confidence ?? null, entry.shadow ?? false]),
    prompt: [prompt.id, prompt.version, prompt.guidance ?? null],
  });
}

function validConfidence(confidence: number | null): boolean {
  return confidence === null || (Number.isFinite(confidence) && confidence >= 0 && confidence <= 1);
}

type Attempted<V> =
  | { readonly answer: ExecutorAnswer<V>; readonly error: null; readonly latencyMs: number }
  | { readonly answer: null; readonly error: AiCallError; readonly latencyMs: number };

/** One call of an executor, with its time limit; a throw or a timeout is an error value, never an exception. */
async function attempt<I, V>(
  executor: IOperationExecutor<I, V>,
  call: Omit<ExecutorCall<I>, "signal">,
  context: OperationContext,
  limit: number = context.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS,
  controller: AbortController = new AbortController(),
): Promise<Attempted<V>> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const relay = (): void => controller.abort();
  context.signal?.addEventListener("abort", relay, { once: true });
  const timedOut = new Promise<AiCallError>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(
        aiCallError({
          kind: AiCallErrorKind.Transport,
          code: AiErrorCode.Timeout,
          message: `the executor did not answer within ${limit} ms`,
          retryable: false,
        }),
      );
    }, limit);
  });
  try {
    const result = await Promise.race([executor.run({ ...call, signal: controller.signal }), timedOut]);
    const latencyMs = Date.now() - started;
    return isAiCallError(result) ? { answer: null, error: result, latencyMs } : { answer: result, error: null, latencyMs };
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    const error = aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.Failed, message, retryable: false });
    return { answer: null, error, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
    context.signal?.removeEventListener("abort", relay);
  }
}

function answerError(message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidOutput, message, retryable: false });
}

type AttemptBase = {
  readonly runId: string;
  readonly n: number;
  readonly endpoint: EndpointKind;
  readonly model: string;
  readonly shadow: boolean;
  /** The calibration id the entry's confidence is read under; null for none. */
  readonly calibration: string | null;
};

function attemptOf(
  base: AttemptBase,
  latencyMs: number,
  status: OperationAttemptStatus,
  confidence: number | null,
  errorType: string | null,
  usage: OperationUsage,
  from: { readonly provider: string | null; readonly generationId: string | null; readonly features?: unknown } | null,
): OperationAttempt {
  return {
    ...base,
    provider: from?.provider ?? null,
    status,
    confidence,
    errorType,
    usage,
    latencyMs,
    generationId: from?.generationId ?? null,
    features: from?.features ?? null,
  };
}

/** The calibration an entry carries (a decision model's or a reranker's), if any. */
function calibrationOf(entry: ExecutorSettings): CalibrationSettings | undefined {
  return "calibration" in entry ? entry.calibration : undefined;
}

/** Whether a calibration is out of date at `at`: past its `expires_at`, or older than `max_age_days`. */
export function calibrationStale(calibration: CalibrationSettings | undefined, at: Date): boolean {
  if (calibration === undefined) {
    return false;
  }
  if (calibration.expires_at !== undefined && Date.parse(calibration.expires_at) <= at.getTime()) {
    return true;
  }
  if (calibration.max_age_days !== undefined && calibration.calibrated_at !== undefined) {
    return Date.parse(calibration.calibrated_at) + calibration.max_age_days * 86_400_000 <= at.getTime();
  }
  return false;
}

/** A shadow attempt in flight: detached from the live chain, with its own limit and its own way to be stopped. */
type ShadowFlight<V> = {
  readonly base: Omit<AttemptBase, "n">;
  readonly controller: AbortController;
  readonly started: number;
  readonly limit: number;
  readonly done: Promise<Attempted<V>>;
};

/** Resolves to null after `ms`; used to bound the wait for a shadow. */
function pausedFor(ms: number): { readonly promise: Promise<null>; readonly cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

/**
 * Runs `definition` over `input` and reports it. Never throws for an operation's own failure: the outcome says what happened
 * and the event was already emitted. `propagate` tells a caller of a required operation to fail the turn.
 */
export async function runOperation<I, V>(
  definition: OperationDefinition<I, V>,
  input: I,
  context: OperationContext,
): Promise<OperationOutcome<V>> {
  const now = context.now ?? ((): Date => new Date());
  const id = definition.id;
  const effective = operationSettings(context.operations, id);
  const prompt = resolvePrompt(id, effective.prompt, context.prompts);
  const chain = effective.executors;
  const runId = (context.newId ?? newRunId)();
  const startedAt = now();
  const base = {
    id: runId,
    tenant: context.tenant,
    sessionId: context.sessionId,
    timelineId: context.timelineId,
    turnId: context.turnId,
    aspect: OPERATIONS[id].aspect as AspectId,
    operation: id,
    trigger: context.trigger,
    refs: {},
    supersedesRunId: null,
    settingsDigest: settingsDigestOf(chain, prompt),
    inputDigest: digest(definition.digestOf ? definition.digestOf(input) : input),
    startedAt,
  };
  const required = definition.required === true;

  const finish = async (
    status: OperationRunStatus,
    attempts: readonly OperationAttempt[],
    extra: { skipReason?: OperationSkipReason; value?: V; error?: AiCallError; decidedBy?: OperationDecidedBy } = {},
  ): Promise<OperationOutcome<V>> => {
    const run: OperationRun = {
      ...base,
      status,
      skipReason: extra.skipReason ?? null,
      result: extra.value === undefined ? null : extra.value,
      decidedBy: extra.decidedBy ?? OperationDecidedBy.Executor,
      finishedAt: now(),
    };
    await context.emit({ kind: operationEventKindOf(status), node: context.node, run, attempts, error: extra.error ?? null, required });
    const failed = status === OperationRunStatus.Failed || status === OperationRunStatus.Escalated;
    return {
      run,
      attempts,
      ...(extra.value === undefined ? {} : { value: extra.value }),
      ...(extra.error === undefined ? {} : { error: extra.error }),
      propagate: required && failed,
    };
  };

  if (context.signal?.aborted) {
    return finish(OperationRunStatus.Skipped, [], { skipReason: OperationSkipReason.Canceled });
  }
  if (!effective.enabled) {
    return finish(OperationRunStatus.Skipped, [], { skipReason: OperationSkipReason.Disabled });
  }
  const own = definition.skip?.(input) ?? null;
  if (own !== null) {
    return finish(OperationRunStatus.Skipped, [], { skipReason: own });
  }
  const runnable = chain.filter((entry) => context.executors[entry.endpoint] !== undefined);
  if (runnable.length === 0) {
    return finish(OperationRunStatus.Skipped, [], { skipReason: OperationSkipReason.NoExecutor });
  }

  const cap = [context.sideBudget?.cap ?? null, effective.budget?.max_tokens ?? null].reduce<number | null>(
    (least, one) => (one === null ? least : least === null ? one : Math.min(least, one)),
    null,
  );
  let runTokens = 0;
  const spentSide = (): boolean => cap !== null && (context.sideBudget?.spent() ?? 0) + runTokens >= cap;

  const bounds = context.historyBounds ?? DEFAULT_HISTORY_BOUNDS;
  const history: readonly HistoryItem[] =
    context.history === undefined
      ? []
      : boundedHistory(
          await context.history.recent({
            operation: operationPurpose(id),
            sessionId: context.sessionId,
            timelineId: context.timelineId,
            limit: bounds.maxItems,
          }),
          bounds,
        );

  let current: I = input;
  const merges: ((value: V) => V)[] = [];
  const live = runnable.filter((entry) => entry.shadow !== true);
  const shadows = runnable.filter((entry) => entry.shadow === true);
  const attempts: OperationAttempt[] = [];
  const startedLive = Date.now();
  const retained = (context.featuresRetentionDays ?? DEFAULT_OPERATION_RETENTION_DAYS) > 0;
  const featuresOf = (answer: ExecutorAnswer<V>): unknown =>
    retained && answer.features !== undefined && answer.features !== null ? redactFeatures(answer.features, context.redact) : null;

  const callFor = (entry: ExecutorSettings): { executor: IOperationExecutor<I, V>; model: string; call: Omit<ExecutorCall<I>, "signal"> } => {
    const endpoint: EndpointKind = entry.endpoint;
    const model = executorModelFor(context.operations, entry, context.main);
    return {
      executor: context.executors[endpoint] as unknown as IOperationExecutor<I, V>,
      model,
      call: { operation: id, endpoint, model, executor: entry, prompt, options: effective.options as Record<string, unknown>, input: current, history },
    };
  };

  // Shadow entries start now, beside the live chain: detached, each under its own short limit. They can neither throw into the live
  // path nor hold it up, and what they cost is never counted against the side-call budget.
  const shadowLimit = Math.min(context.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS, context.shadowTimeoutMs ?? SHADOW_TIMEOUT_MS);
  const flights: ShadowFlight<V>[] = [];
  const shadowNotes: OperationAttempt[] = [];
  for (const entry of shadows) {
    const { executor, model, call } = callFor(entry);
    const base = { runId, endpoint: entry.endpoint, model, shadow: true, calibration: calibrationOf(entry)?.id ?? null };
    if (calibrationStale(calibrationOf(entry), now())) {
      shadowNotes.push(attemptOf({ ...base, n: 0 }, 0, OperationAttemptStatus.StaleCalibration, null, null, EMPTY_USAGE, null));
      continue;
    }
    if (entry.endpoint === ENDPOINT_KINDS.Chat && spentSide()) {
      continue;
    }
    const controller = new AbortController();
    flights.push({ base, controller, started: Date.now(), limit: shadowLimit, done: attempt(executor, call, context, shadowLimit, controller) });
  }

  /** The shadow attempts, after the live ones: a shadow still running is given what time the live chain took, then recorded as timed out. */
  const settleShadows = async (offset: number): Promise<OperationAttempt[]> => {
    const grace = live.length === 0 ? shadowLimit : Date.now() - startedLive;
    const settled = await Promise.all(
      flights.map(async (flight): Promise<Attempted<V> | null> => {
        const wait = pausedFor(Math.min(grace, flight.limit - (Date.now() - flight.started)));
        try {
          return await Promise.race([flight.done, wait.promise]);
        } finally {
          wait.cancel();
        }
      }),
    );
    const out: OperationAttempt[] = [...shadowNotes];
    for (const [at, flight] of flights.entries()) {
      const tried = settled[at] ?? null;
      if (tried === null) {
        flight.controller.abort();
        out.push(attemptOf({ ...flight.base, n: 0 }, Date.now() - flight.started, OperationAttemptStatus.Failed, null, AiErrorCode.Timeout, EMPTY_USAGE, null));
        continue;
      }
      if (tried.error !== null) {
        out.push(attemptOf({ ...flight.base, n: 0 }, tried.latencyMs, OperationAttemptStatus.Failed, null, tried.error.code, EMPTY_USAGE, null));
        continue;
      }
      const answer = tried.answer;
      const confidence = answer.confidence ?? null;
      const from = { provider: answer.provider ?? null, generationId: answer.generationId ?? null, features: featuresOf(answer) };
      const usage = operationUsageOf(answer.usage, answer.cost);
      if (!validConfidence(confidence)) {
        out.push(attemptOf({ ...flight.base, n: 0 }, tried.latencyMs, OperationAttemptStatus.Failed, null, "invalid_confidence", usage, from));
      } else if (definition.accepts !== undefined && !definition.accepts(answer.value)) {
        out.push(attemptOf({ ...flight.base, n: 0 }, tried.latencyMs, OperationAttemptStatus.Failed, confidence, "unknown_label", usage, from));
      } else {
        // recorded, never decides, never used
        out.push(attemptOf({ ...flight.base, n: 0 }, tried.latencyMs, OperationAttemptStatus.Shadow, confidence, null, usage, from));
      }
    }
    return out.map((one, at) => ({ ...one, n: offset + at + 1 }));
  };
  const closing = async (
    status: OperationRunStatus,
    extra: { skipReason?: OperationSkipReason; value?: V; error?: AiCallError; decidedBy?: OperationDecidedBy } = {},
  ): Promise<OperationOutcome<V>> => finish(status, [...attempts, ...(await settleShadows(attempts.length))], extra);

  let lastError: AiCallError | null = null;
  let bypassed = false;
  for (const entry of live) {
    if (context.signal?.aborted) {
      return closing(OperationRunStatus.Skipped, { skipReason: OperationSkipReason.Canceled });
    }
    const endpoint: EndpointKind = entry.endpoint;
    const calibration = calibrationOf(entry);
    // The token cap is the LLM leg's alone: a decision model, a reranker, an embeddings call are not stopped by it.
    if (endpoint === ENDPOINT_KINDS.Chat && spentSide()) {
      bypassed = true;
      continue;
    }
    const { executor, model, call } = callFor(entry);
    const common: AttemptBase = { runId, n: attempts.length + 1, endpoint, model, shadow: false, calibration: calibration?.id ?? null };
    // A confidence read under a calibration that is out of date is not trusted: the model is not called, the next executor decides.
    if (calibrationStale(calibration, now())) {
      attempts.push(attemptOf(common, 0, OperationAttemptStatus.StaleCalibration, null, null, EMPTY_USAGE, null));
      lastError = answerError("the executor's calibration is out of date");
      continue;
    }
    const tried = await attempt(executor, call, context);
    if (tried.error !== null) {
      attempts.push(attemptOf(common, tried.latencyMs, OperationAttemptStatus.Failed, null, tried.error.code, EMPTY_USAGE, null));
      if (tried.error.kind === AiCallErrorKind.Canceled) {
        return closing(OperationRunStatus.Skipped, { skipReason: OperationSkipReason.Canceled, error: tried.error });
      }
      lastError = tried.error;
      continue;
    }
    const answer = tried.answer;
    const usage = operationUsageOf(answer.usage, answer.cost);
    if (endpoint === ENDPOINT_KINDS.Chat) {
      runTokens += usage.total_tokens;
    }
    const confidence = answer.confidence ?? null;
    const from = { provider: answer.provider ?? null, generationId: answer.generationId ?? null, features: featuresOf(answer) };
    if (!validConfidence(confidence)) {
      attempts.push(attemptOf(common, tried.latencyMs, OperationAttemptStatus.Failed, null, "invalid_confidence", usage, from));
      lastError = answerError(`the executor answered a confidence of ${String(confidence)}, outside 0 to 1`);
      continue;
    }
    if (answer.rejected !== undefined) {
      attempts.push(attemptOf(common, tried.latencyMs, OperationAttemptStatus.Failed, confidence, "not_an_allow", usage, from));
      lastError = answerError(answer.rejected);
      continue;
    }
    if (definition.accepts !== undefined && !definition.accepts(answer.value)) {
      attempts.push(attemptOf(common, tried.latencyMs, OperationAttemptStatus.Failed, confidence, "unknown_label", usage, from));
      lastError = answerError("the executor answered a value the operation does not know");
      continue;
    }
    // A decision endpoint that gives no confidence has not decided, whatever floor the entry has: only a chat answer may stand without one.
    if (endpoint !== ENDPOINT_KINDS.Chat && confidence === null) {
      attempts.push(attemptOf(common, tried.latencyMs, OperationAttemptStatus.LowConfidence, null, null, usage, from));
      lastError = answerError("the decision executor answered without a confidence");
      continue;
    }
    const handOver = (): void => {
      if (answer.handover !== undefined) {
        current = answer.handover.input as I;
        if (answer.handover.merge !== undefined) {
          merges.push(answer.handover.merge);
        }
      }
    };
    const floor = entry.min_confidence;
    if (floor !== undefined && (confidence === null || confidence < floor)) {
      attempts.push(attemptOf(common, tried.latencyMs, OperationAttemptStatus.LowConfidence, confidence, null, usage, from));
      lastError = answerError(`the executor's confidence ${confidence === null ? "is missing" : String(confidence)} is below ${floor}`);
      handOver();
      continue;
    }
    attempts.push(attemptOf(common, tried.latencyMs, OperationAttemptStatus.Ok, confidence, null, usage, from));
    return closing(OperationRunStatus.Ok, { value: merges.reduce((value, merge) => merge(value), answer.value) });
  }

  if (attempts.length === 0 && bypassed) {
    return closing(OperationRunStatus.Skipped, { skipReason: OperationSkipReason.BudgetSpent });
  }
  const error =
    lastError ??
    (bypassed
      ? aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.BudgetSpent, message: "the side-call token cap is spent", retryable: false })
      : answerError("no executor of the chain decided"));
  if (definition.escalates === true) {
    return closing(OperationRunStatus.Escalated, { error, decidedBy: OperationDecidedBy.Person });
  }
  return closing(OperationRunStatus.Failed, { error });
}
