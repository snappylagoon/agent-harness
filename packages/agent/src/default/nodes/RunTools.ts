
import { AiErrorCode, deferred } from "@agent-harness/core";
import { AiMessageSchema, AiRole, AiToolResultSchema, aiMessageFromText } from "@agent-harness/core/Authoring";
import type { AiExtension, AiFile, AiMessage, AiToolResult } from "@agent-harness/core/Authoring";
import { AiAskInputInvalid, answerResult, askUserQuestion, expiredQuestionResult } from "../../tools/Ask";
import { AiToolCallState, aiToolCallErrorResult, aiToolCallMoved, aiToolCallRepairRequest } from "../../tools/Call";
import type { AiToolCall } from "../../tools/Call";
import {
  AiToolErrorKind,
  AiToolErrorSchema,
  aiToolCompleted,
  aiToolErrorForModel,
  aiToolErrorRepairable,
  aiToolFailed,
  aiToolSpecNeedsApproval,
} from "../../tools/Contract";
import type { AiToolCompleted, AiToolFailed, AiToolOutcome } from "../../tools/Contract";
import { AiToolBatch, ended, type DetachedToolCall } from "../../tools/Execution";
import { jobMovedToBackgroundText } from "../../tools/Jobs";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { TIME_UP_TOOL_REFUSAL, wrapUpReached } from "../../engine/Budget";
import { aiGraphStepNow, emitEvent } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";
import { announce } from "../../engine/ToolNotes";
import {
  AiToolRepairRequestedEvent,
  AiToolRepairedEvent,
  AiToolResultEvent,
  AiToolStartedEvent,
} from "../../events/Kinds";
import { answersOf, expiredAsksOf } from "../../records/Calls";
import { aiAgentContextCalls } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import {
  AiRepairRequestedSchema,
  AiToolDispatchedSchema,
  AiToolErroredSchema,
  AiToolClosedSchema,
  AiToolRepairedSchema,
  requestAnsweredBy,
  stepMessage,
} from "../../records/Messages";
import type { AiAnswered, AiAskExpired, AiRepairRequested } from "../../records/Messages";
import { postToolBatch, postToolUse } from "./ToolHooks";

const C = AiToolCallState;

export class RunTools extends AiNode {
  override readonly interruptible: boolean = false;

  constructor(name?: string | null) {
    super(name ?? "run_tools");
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    if (step.cancellation.requested !== null) {
      return AiNodeOutput.canceled();
    }
    const calls = aiAgentContextCalls(input.context);
    const resultId = step.ids();
    const now = aiGraphStepNow(step);
    const recorded: AiExtension[] = [];
    const results = new Map<string, AiToolResult>();
    const files = new Map<string, readonly AiFile[]>();
    const settled = new Map<string, AiToolCall>();
    const answers = answersOf(input.context.turn.messages);
    const expiredAsks = expiredAsksOf(input.context.turn.messages);

    const started = async (call: AiToolCall): Promise<void> => {
      await emitEvent(step, AiToolStartedEvent, { call });
    };

    const batch = new AiToolBatch(step.tools, step.toolset.enabled, {
      limit: step.maxConcurrentTools,
      onStart: started,
      jobs: step.jobs,
      assignments: step.assignments,
      delegates: step.delegates,
      conversationId: input.context.conversationId,
      permissions: step.permissions,
    });

    try {
      for (const call of calls) {
        if ((call.state === C.Denied || call.state === C.Failed) && call.error !== null) {
          results.set(call.toolUseId, aiToolCallErrorResult(call, aiToolErrorForModel(call.error)));
          continue;
        }
        if (call.state !== C.Pending && call.state !== C.Replied) {
          continue;
        }
        const timeUp = wrapUpReached(input.context, now);
        const spec = step.toolset.specs.get(call.name);
        if (!timeUp && spec !== undefined && spec.location === "client") {
          const done = asked(call, answers, expiredAsks, resultId, now);
          if (done.result === null) {
            throw new Error("an asked call ends with a result");
          }
          results.set(call.toolUseId, done.result);
          settled.set(call.toolUseId, done);
          if (done.error !== null) {
            recorded.push(AiToolErroredSchema.parse({ toolUseId: call.toolUseId, error: done.error }));
          }
          await emitEvent(step, AiToolResultEvent, { call: done, why: null });
          continue;
        }
        if (timeUp || needsApproval(step, call)) {
          const error = AiToolErrorSchema.parse({
            kind: AiToolErrorKind.Denied,
            code: timeUp ? AiErrorCode.BudgetSpent : AiErrorCode.NotApproved,
            message: timeUp ? TIME_UP_TOOL_REFUSAL : "it needs a person's approval, and has none",
            retryable: false,
          });
          const result = aiToolCallErrorResult(call, aiToolErrorForModel(error));
          const refused = aiToolCallMoved(call, C.Failed, { error, result, resultMessageId: resultId, resolvedAt: now });
          recorded.push(AiToolErroredSchema.parse({ toolUseId: call.toolUseId, error }));
          results.set(call.toolUseId, result);
          settled.set(call.toolUseId, refused);
          await emitEvent(step, AiToolResultEvent, { call: refused, why: timeUp ? "time is up" : "not approved" });
          continue;
        }
        recorded.push(AiToolDispatchedSchema.parse({ toolUseId: call.toolUseId, attempt: call.attempt, at: now }));
        const running = aiToolCallMoved(call, C.Running, { dispatchedAt: now });
        batch.dispatch(running);
      }
    } catch (error) {
      batch.close();
      throw error;
    }

    try {
      const stop = Promise.race([step.cancellation.wait(), step.steering.waitInject()]);
      const detachRunning = () => step.cancellation.requested === null && step.jobs !== null;
      for await (const [running, outcome] of batch.results(stop, { detachRunning })) {
        const raw = answeredBy(outcome);
        const answered = raw.kind === "completed" ? await postToolUse(step, running, raw) : raw;
        const done = ended(running, answered, { resultId, now: aiGraphStepNow(step) });
        if (done.result === null) {
          throw new Error("an ended call carries its result");
        }
        results.set(running.toolUseId, done.result);
        if (answered.kind === "completed" && answered.files.length > 0) {
          files.set(running.toolUseId, answered.files);
        }
        settled.set(running.toolUseId, done);
        if (done.error !== null) {
          recorded.push(AiToolErroredSchema.parse({ toolUseId: done.toolUseId, error: done.error }));
        }
        await announce(step, done, answered);
        await emitEvent(step, AiToolResultEvent, { call: done, why: null });
      }
    } finally {
      batch.close();
    }
    const interrupted = batch.stopped && step.cancellation.requested === null;
    const canceled = batch.stopped && !interrupted;
    if (interrupted && batch.detachedCalls.length > 0 && step.jobs !== null) {
      await backgroundDetached(step, batch.detachedCalls, results, settled, resultId);
    } else if (batch.detachedCalls.length > 0) {
      for (const active of batch.detachedCalls) {
        active.controller.abort();
      }
    }
    if (interrupted) {
      await interruptOpen(step, calls, results, settled, recorded, resultId);
    }
    if (!batch.stopped) {
      postToolBatch(step, calls.map((call) => settled.get(call.toolUseId) ?? call));
    }

    const messages: AiMessage[] = [];
    const ordered = calls.flatMap((c) => {
      const found = results.get(c.toolUseId);
      return found !== undefined ? [found] : [];
    });
    if (ordered.length > 0) {
      const said = calls.flatMap((c) => files.get(c.toolUseId) ?? []);
      messages.push(AiMessageSchema.parse({ id: resultId, role: AiRole.TOOL, content: [...ordered, ...said] }));
    }
    const request = batch.stopped ? null : await repairs(input.context, step, calls, settled, resultId, recorded);
    if (recorded.length > 0) {
      messages.push(stepMessage(recorded));
    }
    if (request !== null) {
      messages.push(request);
    }
    return canceled ? AiNodeOutput.canceled(null, { messages }) : AiNodeOutput.success(messages);
  }
}

const INTERRUPTED = "interrupted: the person sent a new message, so this call was stopped before it finished; read the message and answer it";

async function backgroundDetached(
  step: AiGraphStep,
  detached: readonly DetachedToolCall[],
  results: Map<string, AiToolResult>,
  settled: Map<string, AiToolCall>,
  resultId: string,
): Promise<void> {
  const jobs = step.jobs;
  if (jobs === null) {
    return;
  }
  for (const active of detached) {
    if (results.has(active.call.toolUseId)) {
      continue;
    }
    const spec = step.toolset.specs.get(active.call.name);
    const elapsedSeconds = Math.max(0, (Date.now() - active.startedAtMs) / 1000);
    const timeoutSeconds = spec === undefined ? undefined : Math.max(1, Math.ceil(spec.timeoutSeconds - elapsedSeconds));
    const doneInBackground = deferred();
    try {
      const job = await jobs.start({
        tool: active.call.name,
        callId: active.call.callId,
        caller: active.call.caller ?? step.caller,
        ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
        run: async (signal) => {
          const onAbort = (): void => {
            active.controller.abort(signal.reason);
          };
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener("abort", onAbort, { once: true });
          }
          try {
            const outcome = answeredBy(await active.outcome);
            if (outcome.kind === "failed") {
              throw new Error(aiToolErrorForModel(outcome.error));
            }
            return outcome.output;
          } finally {
            signal.removeEventListener("abort", onAbort);
            doneInBackground.resolve();
          }
        },
      });
      jobs.noteDetached?.(doneInBackground.promise);
      const done = ended(active.call, aiToolCompleted(jobMovedToBackgroundText(job)), {
        resultId,
        now: aiGraphStepNow(step),
      });
      if (done.result === null) {
        throw new Error("an ended call carries its result");
      }
      results.set(active.call.toolUseId, done.result);
      settled.set(active.call.toolUseId, done);
      await emitEvent(step, AiToolResultEvent, { call: done, why: null });
    } catch {
      active.controller.abort();
    }
  }
}

async function interruptOpen(
  step: AiGraphStep,
  calls: readonly AiToolCall[],
  results: Map<string, AiToolResult>,
  settled: Map<string, AiToolCall>,
  recorded: AiExtension[],
  resultId: string,
): Promise<void> {
  for (const call of calls) {
    if (results.has(call.toolUseId) || (call.state !== C.Pending && call.state !== C.Replied)) {
      continue;
    }
    const result = AiToolResultSchema.parse({ toolUseId: call.toolUseId, output: INTERRUPTED, isError: true });
    const closed = aiToolCallMoved(call, C.Canceled, { error: null, result, resultMessageId: resultId, resolvedAt: aiGraphStepNow(step) });
    results.set(call.toolUseId, result);
    settled.set(call.toolUseId, closed);
    recorded.push(AiToolClosedSchema.parse({ toolUseId: call.toolUseId, reason: INTERRUPTED, failed: false }));
    await emitEvent(step, AiToolResultEvent, { call: closed, why: INTERRUPTED });
  }
}

async function repairs(
  context: AiAgentContext,
  step: AiGraphStep,
  calls: readonly AiToolCall[],
  settled: ReadonlyMap<string, AiToolCall>,
  resultId: string,
  recorded: AiExtension[],
): Promise<AiMessage | null> {
  const first = calls[0];
  if (first === undefined) {
    return null;
  }
  const final = calls.map((call) => settled.get(call.toolUseId) ?? call);
  const answers = requestAnsweredBy(context.messages, first.sourceMessageId);
  const succeeded = final.filter((call) => call.state === C.Succeeded);
  if (answers !== null && succeeded.length > 0) {
    await repaired(step, answers, succeeded, recorded);
  }

  const inputFailed = final.filter((call) => call.state === C.Failed && call.error !== null && aiToolErrorRepairable(call.error));
  const attempt = answers !== null ? answers.attempt + 1 : 1;
  if (inputFailed.length === 0 || attempt >= step.maxToolAttempts) {
    return null;
  }
  const requestId = step.ids();
  const whole = inputFailed.length === calls.length;
  const chain = [...(answers !== null ? answers.chain : []), first.sourceMessageId, resultId, requestId];
  recorded.push(
    AiRepairRequestedSchema.parse({
      messageId: requestId,
      toolUseIds: inputFailed.map((call) => call.toolUseId),
      tools: inputFailed.map((call) => call.name),
      attempt,
      chain: whole ? chain : [],
    }),
  );
  await emitEvent(step, AiToolRepairRequestedEvent, { calls: inputFailed, attempt, requestMessageId: requestId });
  return aiMessageFromText(AiRole.USER, inputFailed.map((call) => aiToolCallRepairRequest(call)).join("\n"), { id: requestId });
}

async function repaired(
  step: AiGraphStep,
  answers: AiRepairRequested,
  succeeded: readonly AiToolCall[],
  recorded: AiExtension[],
): Promise<void> {
  const unused = [...succeeded];
  const pairs: (readonly [string, AiToolCall])[] = [];
  for (const [index, failedId] of answers.toolUseIds.entries()) {
    const name = answers.tools[index];
    const at = unused.findIndex((call) => call.name === name);
    if (at >= 0) {
      const by = unused.splice(at, 1)[0] as AiToolCall;
      pairs.push([failedId, by]);
    }
  }
  if (pairs.length === 0) {
    return;
  }
  const hidden = pairs.length === answers.toolUseIds.length && answers.chain.length > 0;
  recorded.push(
    AiToolRepairedSchema.parse({
      failed: pairs.map(([failed]) => failed),
      by: pairs.map(([, by]) => by.toolUseId),
      hides: hidden ? answers.chain : [],
    }),
  );
  for (const [failedId, by] of pairs) {
    await emitEvent(step, AiToolRepairedEvent, { call: by, repaired: [failedId], hidden });
  }
}

function asked(
  call: AiToolCall,
  answers: ReadonlyMap<string, AiAnswered>,
  expiredAsks: ReadonlyMap<string, AiAskExpired>,
  resultId: string,
  now: Date,
): AiToolCall {
  let outcome: AiToolCompleted | AiToolFailed;
  try {
    const ask = askUserQuestion(call);
    const answered = answers.get(call.toolUseId);
    const expired = expiredAsks.get(call.toolUseId);
    if (call.state === C.Replied && answered !== undefined) {
      outcome = aiToolCompleted(answerResult(ask, answered.answer));
    } else if (call.state === C.Replied && expired !== undefined) {
      outcome = aiToolCompleted(expiredQuestionResult(ask, expired.seconds));
    } else {
      outcome = aiToolFailed(
        AiToolErrorSchema.parse({
          kind: AiToolErrorKind.Denied,
          code: AiErrorCode.NotAsked,
          message: "it needs a person's answer, and has none",
          retryable: false,
        }),
      );
    }
  } catch (error) {
    if (!(error instanceof AiAskInputInvalid)) {
      throw error;
    }
    outcome = aiToolFailed(error.error);
  }
  return ended(aiToolCallMoved(call, C.Running, { dispatchedAt: now }), outcome, { resultId, now });
}

function needsApproval(step: AiGraphStep, call: AiToolCall): boolean {
  const spec = step.toolset.specs.get(call.name);
  return spec !== undefined && aiToolSpecNeedsApproval(spec) && call.state !== C.Replied;
}

function answeredBy(outcome: AiToolOutcome): AiToolCompleted | AiToolFailed {
  if (outcome.kind === "deferred") {
    return aiToolFailed(
      AiToolErrorSchema.parse({
        kind: AiToolErrorKind.Target,
        code: AiErrorCode.DeferralUnavailable,
        message: "the tool deferred its answer",
        retryable: false,
      }),
    );
  }
  return outcome;
}

export const RUN_TOOLS = new RunTools();
