/**
 * `run tools`: dispatch every runnable call of the batch, collect each result, and append them together.
 *
 * Each call that may run is recorded as one `AiToolDispatched`, reported `-> running`, and invoked as a task, at most
 * `maxConcurrentTools` at once. The tasks are not values, so they never leave this node. Their outcomes are collected as
 * they arrive, in any order: `succeeded` with its output, or `failed` with its error, an `AiToolErrored` beside the error
 * result the model reads, `tool.started` and `tool.result`. Then every result goes into **one** `tool` message, in call
 * order, a denied call's error result among them, so the conversation never shows half a batch.
 *
 * A cancel asked for before dispatch stops here with nothing sent. A cancel while results are coming in stops the rest at
 * once (`canceled`): what arrived is appended, and the closer answers the others. A deferred outcome needs phase 5's
 * suspend, so until then it fails the call.
 *
 * A call whose tool needs approval and that no person approved is never sent, whatever graph led here: it fails `denied`,
 * so a graph that skips the approval node fails closed and the human-in-the-loop rule holds.
 *
 * **A call whose input does not fit its tool is asked about again.** When a call fails with `kind = input` and attempts
 * remain, the error result is appended as for any failure, and one `user` message follows it, last: it names the tool,
 * shows the input and the error, and asks for the same tool again corrected (`AiRepairRequested` records it). The model's
 * answer is the next ordinary pass. When that corrected call works, `AiToolRepaired` records which messages of the failed
 * attempt `toContext()` leaves out from then on; the transcript and the events keep them. Only `input` is repaired, and
 * only a whole failed batch is hidden.
 */

import { AiMessageSchema, AiRole, AiToolResultSchema, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiExtension, AiFile, AiMessage, AiToolResult } from "@agent-harness/core/Messages";
import { AiAskInputInvalid, answerResult, askUserQuestion } from "../../tools/Ask";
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
import { AiToolBatch, ended } from "../../tools/Execution";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { aiGraphStepNow, emitEvent } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";
import { announce } from "../../engine/ToolNotes";
import {
  AiToolRepairRequestedEvent,
  AiToolRepairedEvent,
  AiToolResultEvent,
  AiToolStartedEvent,
} from "../../events/Kinds";
import { answersOf } from "../../records/Calls";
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
import type { AiAnswered, AiRepairRequested } from "../../records/Messages";
import { postToolBatch, postToolUse } from "./ToolHooks";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

const C = AiToolCallState;

export class RunTools extends AiNode {
  /** Its tasks are in flight until it returns; it races the cancel itself. */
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
    // the files a call's tool gave the model to read, said after the results
    const files = new Map<string, readonly AiFile[]>();
    // each call as this node left it: what a repair reads
    const settled = new Map<string, AiToolCall>();
    const answers = answersOf(input.context.turn.messages);

    const started = async (call: AiToolCall): Promise<void> => {
      await emitEvent(step, AiToolStartedEvent, { call });
    };

    const batch = new AiToolBatch(step.tools, step.toolset.enabled, {
      limit: step.maxConcurrentTools,
      onStart: started,
      jobs: step.jobs,
      delegates: step.delegates,
      conversationId: input.context.conversationId,
      permissions: step.permissions,
    });

    try {
      for (const call of calls) {
        if ((call.state === C.Denied || call.state === C.Failed) && call.error !== null) {
          // ended before this node ran
          results.set(call.toolUseId, aiToolCallErrorResult(call, aiToolErrorForModel(call.error)));
          continue;
        }
        if (call.state !== C.Pending && call.state !== C.Replied) {
          continue;
        }
        const spec = step.toolset.specs.get(call.name);
        if (spec !== undefined && spec.location === "client") {
          // a person answers it, not a runtime
          const done = asked(call, answers, resultId, now);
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
        if (needsApproval(step, call)) {
          const error = AiToolErrorSchema.parse({
            kind: AiToolErrorKind.Denied,
            code: AiErrorCode.NotApproved,
            message: "it needs a person's approval, and has none",
            retryable: false,
          });
          const result = aiToolCallErrorResult(call, aiToolErrorForModel(error));
          const refused = aiToolCallMoved(call, C.Failed, { error, result, resultMessageId: resultId, resolvedAt: now });
          recorded.push(AiToolErroredSchema.parse({ toolUseId: call.toolUseId, error }));
          results.set(call.toolUseId, result);
          settled.set(call.toolUseId, refused);
          await emitEvent(step, AiToolResultEvent, { call: refused, why: "not approved" });
          continue;
        }
        recorded.push(AiToolDispatchedSchema.parse({ toolUseId: call.toolUseId, attempt: call.attempt, at: now }));
        const running = aiToolCallMoved(call, C.Running, { dispatchedAt: now });
        batch.dispatch(running);
      }
    } catch (error) {
      // a throw (a refused commit, say) leaves no tool running behind it
      batch.close();
      throw error;
    }

    try {
      // raced, so a cancel ends the wait now, and so does a person's message: the commands in flight are stopped and it is said right away
      for await (const [running, outcome] of batch.results(Promise.race([step.cancellation.wait(), step.steering.waitInject()]))) {
        // `post_tool_use`: after the runtime's redaction, so a hook never sees what the redactor scrubbed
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
      // a throw (a refused commit, say) leaves no tool running behind it
      batch.close();
    }
    // stopped with no cancel asked: a person's message interrupted the batch; the turn goes on
    const interrupted = batch.stopped && step.cancellation.requested === null;
    const canceled = batch.stopped && !interrupted;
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
      // last, so the model's next pass answers it
      messages.push(request);
    }
    return canceled ? AiNodeOutput.canceled(null, { messages }) : AiNodeOutput.success(messages);
  }
}

/** What the model reads for a command a person's message stopped. */
const INTERRUPTED = "interrupted: the person sent a new message, so this call was stopped before it finished; read the message and answer it";

/**
 * A person's message stopped the batch: each call with no result yet (running, or waiting for a slot) is answered with an error the model
 * reads and moves `-> canceled`, so every `tool_use` has its result and the turn goes on to say the message.
 */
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

/**
 * What this batch means for a repair: record the failed attempt a corrected call just replaced, and, for a call that failed
 * with an input that does not fit, the request for a new one. Returns that request, or null.
 */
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
    // nothing to ask, or attempts are spent: the errors are carried, and nothing is hidden
    return null;
  }
  const requestId = step.ids();
  // an assistant message is hidden whole, or not at all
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

/**
 * The model answered a repair request: each failed call whose tool a call of this batch now ran well is repaired. When
 * every failed call is, the failed attempt is left out of what the model sees.
 */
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

/** A call a person answers, ended: its result is what they answered, or why there is none. */
function asked(call: AiToolCall, answers: ReadonlyMap<string, AiAnswered>, resultId: string, now: Date): AiToolCall {
  let outcome: AiToolCompleted | AiToolFailed;
  try {
    const ask = askUserQuestion(call);
    const answered = answers.get(call.toolUseId);
    if (call.state === C.Replied && answered !== undefined) {
      outcome = aiToolCompleted(answerResult(ask, answered.answer));
    } else {
      // a graph with no `ask` node: nobody was asked, and it fails closed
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
    // an input that does not fit: the model is asked to correct it
    outcome = aiToolFailed(error.error);
  }
  return ended(aiToolCallMoved(call, C.Running, { dispatchedAt: now }), outcome, { resultId, now });
}

/** A call whose tool needs approval and that nobody approved: the approval node never saw it. */
function needsApproval(step: AiGraphStep, call: AiToolCall): boolean {
  const spec = step.toolset.specs.get(call.name);
  return spec !== undefined && aiToolSpecNeedsApproval(spec) && call.state !== C.Replied;
}

/**
 * What a runtime answered, as one this loop can wait for: a deferral needs phase 5's suspend, so until then it fails the
 * call.
 */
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
