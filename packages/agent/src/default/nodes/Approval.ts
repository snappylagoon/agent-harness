
import {
  hold,
} from "@agent-harness/core/ask/index";
import {
  type AiAnswer,
  type AiApprovalDuration,
  type AiCallError,
  isAiCallError,
  aiMessageExtensions,
  type AiExtension,
  type AiMessage,
  ENDPOINT_KINDS,
  AiUsageSchema,
  OPERATIONS,
  AiErrorCode,
  OperationAttemptStatus,
} from "@agent-harness/core";
import type { AiApprovalAsk, AiQuestionAsk } from "@agent-harness/core/ask/index";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { AiDecision } from "@agent-harness/core/operations/Results";
import { OperationRunStatus, OperationTrigger } from "@agent-harness/core/operations/Run";
import type { OperationAttempt } from "@agent-harness/core/operations/Run";
import type { PermissionCheckInput } from "../../operations/Chat";
import type { ExecutorMap, IOperationExecutor } from "../../operations/Executor";
import type { HistoryItem, IOperationHistory } from "../../operations/History";
import { runOperation } from "../../operations/RunOperation";
import type { OperationDefinition } from "../../operations/RunOperation";
import { operationContextOf } from "../../operations/Wire";
import { askToolApproval, attributed } from "../../tools/Approval";
import {
  AiApprovalVerdictKind,
  approvalDenialOf,
  approvalVerdictOfAnswer,
  approvalVerdictOfHeld,
} from "../../tools/ApprovalVerdict";
import type { AiApprovalVerdict } from "../../tools/ApprovalVerdict";
import { AiToolCallState, aiToolCallMoved } from "../../tools/Call";
import type { AiToolCall } from "../../tools/Call";
import { AiToolErrorKind, AiToolErrorSchema } from "../../tools/Contract";
import type { AiToolSpec } from "../../tools/Contract";
import { denied as deniedCommand, refusal as commandRefusal } from "../../tools/Commands";
import { AiShellProfile, isHighRisk, shellCommandsOf, verdictFor } from "../../tools/Permissions";
import { classifyCommand } from "../../tools/ShellRisk";
import { readOnlyRefusal } from "../../tools/ShellHints";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { wrapUpReached } from "../../engine/Budget";
import { aiGraphStepNow, emitEvent } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";
import {
  AiToolApprovalAcceptedEvent,
  AiToolApprovalDeniedEvent,
  AiToolApprovalRequestedEvent,
  AiToolResultEvent,
} from "../../events/Kinds";
import { AiCauseCode, turnCause } from "../../records/Cause";
import { aiAgentContextCalls, aiAgentContextSentMessages } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import {
  AiApprovalExtension,
  AiApprovalSchema,
  AiDecidedSchema,
  AiToolErroredSchema,
  AiToolInputModifiedSchema,
  STEP,
  standingApproval,
  stepMessage,
} from "../../records/Messages";
import type { AiApproval } from "../../records/Messages";
import { permissionRequest, preToolUse } from "./ToolHooks";
import type { AiExpired, AiWaitingKind, AiWaitingOn } from "../../records/Suspension";

const C = AiToolCallState;
export const PERMISSION_CHECK = OPERATIONS["permission.check"].id;

type Answer = AiApprovalVerdict;


export function isExpired(resolved: AiAnswer | AiExpired): resolved is AiExpired {
  return "kind" in resolved && resolved.kind === "expired";
}

export class Approval extends AiNode {
  override readonly holds: boolean = true;

  private readonly history: IOperationHistory | undefined;
  private readonly executors: ExecutorMap | undefined;

  constructor(name?: string | null, init: { readonly history?: IOperationHistory; readonly executors?: ExecutorMap } = {}) {
    super(name ?? "approval");
    this.history = init.history;
    this.executors = init.executors;
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const decided: AiExtension[] = [];
    const waiting: AiWaitingOn[] = [];
    const batch = { tokens: 0 };
    const recorded = (): AiMessage[] => (decided.length > 0 ? [stepMessage(decided)] : []);

    if (wrapUpReached(input.context, aiGraphStepNow(step))) {
      return AiNodeOutput.success();
    }

    const listed = aiAgentContextCalls(input.context);
    const pre = await preToolUse(step, listed, (call, spec) => {
      const id = askToolApproval(call, spec).id;
      return step.outstanding.has(id) || step.resolutions.has(id);
    });
    for (const asked of listed) {
      const spec = step.toolset.specs.get(asked.name);
      if (asked.state !== C.Pending || spec === undefined) {
        continue;
      }
      const gated = pre.get(asked.toolUseId);
      if (gated !== undefined && gated.kind === "block") {
        decided.push(AiToolErroredSchema.parse({ toolUseId: asked.toolUseId, error: gated.error }));
        const blocked = aiToolCallMoved(asked, C.Denied, { decidedBy: "hook", resolvedAt: aiGraphStepNow(step), error: gated.error });
        await emitEvent(step, AiToolResultEvent, { call: blocked, why: gated.error.message });
        continue;
      }
      const forced = gated !== undefined && gated.ask;
      let call = asked;
      if (gated !== undefined && gated.input !== null) {
        decided.push(AiToolInputModifiedSchema.parse({ toolUseId: asked.toolUseId, input: gated.input }));
        call = { ...asked, input: gated.input };
      }
      const commands = shellCommandsOf(spec, call.input);
      const ruled = commands.map((command) => deniedCommand(command, step.permissions?.denyCommands)).find((rule) => rule !== null);
      if (ruled !== undefined && ruled !== null) {
        await refused(step, call, decided, `rule:command:${ruled}`, commandRefusal(ruled));
        continue;
      }
      const readOnly = step.permissions?.shellProfile === AiShellProfile.ReadOnly && commands.length > 0;
      if (readOnly) {
        const unread = commands.map((command) => ({ command, verdict: classifyCommand(command, { readOnlyGh: true }) })).find((one) => one.verdict.risk !== "safe");
        if (unread !== undefined) {
          await refused(step, call, decided, "rule:profile:read_only", readOnlyRefusal(unread.command, unread.verdict.reason));
          continue;
        }
      }
      const verdict = verdictFor(spec, step.permissions, { autoApprove: step.autoApprove, caller: step.caller });
      if (verdict.verdict === "allow" && !forced) {
        if (!verdict.silent) {
          await automatic(step, call, decided, verdict.by, verdict.reason);
        }
        continue;
      }
      if (verdict.verdict === "deny") {
        await refused(step, call, decided, verdict.by, verdict.reason);
        continue;
      }
      const askRule = verdict.verdict === "ask" && verdict.by.startsWith("rule:");
      if (verdict.verdict !== "allow" && !forced && !askRule && (readOnly || step.tools?.unasked?.({ tool: call.name, input: call.input, allow: step.permissions?.allow ?? [], conversationId: input.context.conversationId }) === true)) {
        await automatic(step, call, decided, "policy:full_folder", `${call.name} needs no asking here: a read-only shell command, or a folder given with full access`);
        continue;
      }
      const risky = commands.some((command) => classifyCommand(command).risk === "risky");
      if (verdict.verdict === "check" && !forced && !risky) {
        const checked = await checkedBy(step, input.context, call, spec, decided, batch, { history: this.history, executors: this.executors });
        if (checked !== null) {
          await automatic(step, call, decided, `auto:${checked.address}`, checked.reason);
          continue;
        }
      }
      const standing = forced ? null : standingOf(step, input.context, decided, call);
      if (standing !== null) {
        decided.push(standing);
        const approved = aiToolCallMoved(call, C.Replied, { decidedBy: standing.by });
        await emitEvent(step, AiToolApprovalAcceptedEvent, {
          call: approved,
          decidedBy: standing.by || "policy",
          automatic: true,
        });
        continue;
      }
      const ended = await approvalOf(step, call, spec, decided, recorded, waiting);
      if (ended !== null) {
        return ended;
      }
    }
    if (waiting.length > 0) {
      return AiNodeOutput.suspended(waiting, recorded());
    }
    return AiNodeOutput.success(recorded());
  }
}

async function approvalOf(
  step: AiGraphStep,
  call: AiToolCall,
  spec: AiToolSpec,
  decided: AiExtension[],
  recorded: () => AiMessage[],
  waiting: AiWaitingOn[],
): Promise<AiNodeOutput | null> {
  const ask = askToolApproval(call, spec);
  const resolved = step.resolutions.get(ask.id);
  const timeout = step.approvalTimeout;
  let asking: AiToolCall;
  let answer: Answer;
  if (resolved !== undefined) {
    const known = step.outstanding.get(ask.id);
    asking = known !== undefined ? known.call : aiToolCallMoved(call, C.AwaitingReply);
    answer = fromResolution(resolved, step);
  } else {
    const deadline = timeout !== null ? new Date(aiGraphStepNow(step).getTime() + timeout * 1000) : null;
    asking = aiToolCallMoved(call, C.AwaitingReply, { deadline });
    if (!step.outstanding.has(ask.id)) {
      const hooked = await permissionRequest(step, call, spec, ask, deadline);
      if (hooked !== null && hooked.kind === "allow") {
        await automatic(step, call, decided, "auto:hook", hooked.reason);
        return null;
      }
      if (hooked !== null) {
        await refused(step, call, decided, hooked.by, hooked.reason, AiErrorCode.HookBlocked);
        return null;
      }
      await emitEvent(step, AiToolApprovalRequestedEvent, {
        call: asking,
        access: spec.access,
        askId: ask.id,
        accessReason: spec.accessReason,
      });
    }
    if (step.suspend && step.approver === null) {
      waiting.push(waitingOn(step, "approval", ask, asking));
      return null;
    }
    answer = await answerOf(step, spec, asking, timeout);
    if (answer.kind === AiApprovalVerdictKind.TimedOut && step.suspend) {
      waiting.push(waitingOn(step, "approval", ask, asking));
      return null;
    }
  }
  if (answer.kind === AiApprovalVerdictKind.Canceled) {
    return AiNodeOutput.canceled(null, { messages: recorded() });
  }
  if (answer.kind === AiApprovalVerdictKind.Approved) {
    const approved = aiToolCallMoved(asking, C.Replied, { decidedBy: answer.by });
    decided.push(
      AiApprovalSchema.parse({
        toolUseId: call.toolUseId,
        approved: true,
        by: answer.by,
        tool: call.name,
        duration: answer.duration,
      }),
    );
    await emitEvent(step, AiToolApprovalAcceptedEvent, { call: approved, decidedBy: answer.by });
    return null;
  }
  const { by, reason: why, code } = approvalDenialOf(answer);
  decided.push(AiApprovalSchema.parse({ toolUseId: call.toolUseId, approved: false, by, reason: why }));
  const denied = aiToolCallMoved(asking, C.Denied, {
    decidedBy: by,
    resolvedAt: aiGraphStepNow(step),
    error: AiToolErrorSchema.parse({ kind: AiToolErrorKind.Denied, code, message: why, retryable: false }),
  });
  await emitEvent(step, AiToolApprovalDeniedEvent, { call: denied, decidedBy: by, reason: why });
  await emitEvent(step, AiToolResultEvent, { call: denied, why });
  if (answer.kind === AiApprovalVerdictKind.TimedOut) {
    return null;
  }
  if (step.onDeny === "tell_model" && answer.kind !== AiApprovalVerdictKind.ApproverFailed) {
    return null;
  }
  if (answer.kind === AiApprovalVerdictKind.Declined) {
    const declined = turnCause(AiCauseCode.ApprovalDeclined, `${by} declined the call to ${call.name}: ${why}`, {
      source: "node:approval",
      detail: { by, tool: call.name, reason: why },
    });
    return AiNodeOutput.canceled(`approval declined by ${by}: ${why}`, { messages: recorded(), cause: declined });
  }
  return AiNodeOutput.failed(broke(answer, call), recorded());
}

function standingOf(
  step: AiGraphStep,
  context: AiAgentContext,
  decided: readonly AiExtension[],
  call: AiToolCall,
): AiApproval | null {
  const now = decided.length > 0 ? [stepMessage(decided)] : [];
  const who = step.caller !== null ? step.caller.id : null;
  const approved = standingApproval([...context.messages, ...now], [...context.turn.messages, ...now], call.name, who);
  if (approved === null) {
    return null;
  }
  return AiApprovalSchema.parse({
    toolUseId: call.toolUseId,
    approved: true,
    by: approved.by,
    reason: `approved for the ${approved.duration} by ${approved.by}`,
    tool: call.name,
    automatic: true,
  });
}

async function automatic(
  step: AiGraphStep,
  call: AiToolCall,
  decided: AiExtension[],
  by: string,
  reason: string,
): Promise<void> {
  decided.push(AiApprovalSchema.parse({ toolUseId: call.toolUseId, approved: true, by, reason, tool: call.name, automatic: true }));
  const approved = aiToolCallMoved(call, C.Replied, { decidedBy: by });
  await emitEvent(step, AiToolApprovalAcceptedEvent, { call: approved, decidedBy: by, automatic: true });
}

async function refused(
  step: AiGraphStep,
  call: AiToolCall,
  decided: AiExtension[],
  by: string,
  reason: string,
  code: string = AiErrorCode.DeniedByRule,
): Promise<void> {
  decided.push(AiApprovalSchema.parse({ toolUseId: call.toolUseId, approved: false, by, reason, code, tool: call.name }));
  const denied = aiToolCallMoved(call, C.Denied, {
    decidedBy: by,
    resolvedAt: aiGraphStepNow(step),
    error: AiToolErrorSchema.parse({ kind: AiToolErrorKind.Denied, code, message: reason, retryable: false }),
  });
  await emitEvent(step, AiToolApprovalDeniedEvent, { call: denied, decidedBy: by, reason });
  await emitEvent(step, AiToolResultEvent, { call: denied, why: reason });
}

export const ALLOW_CONFIDENCE = 0.97;

export const PERMISSION_OPERATION: OperationDefinition<PermissionCheckInput, AiDecision> = {
  id: PERMISSION_CHECK,
  required: false,
  escalates: true,
  accepts: (value) => typeof value === "object" && value !== null && typeof (value as { yes?: unknown }).yes === "boolean",
  digestOf: (input) => ({ tool: input.tool, shape: input.shape }),
};

function shapeOf(input: unknown): string {
  return typeof input === "object" && input !== null && !Array.isArray(input) ? Object.keys(input).sort().join(",") : typeof input;
}

function verdictsOf(context: AiAgentContext, call: AiToolCall): HistoryItem[] {
  const shape = shapeOf(call.input);
  const shapes = new Map<string, string>();
  for (const message of context.messages) {
    for (const part of message.content) {
      if (part.kind === "tool_use") {
        shapes.set(part.toolUseId, shapeOf(part.input));
      }
    }
  }
  const items: HistoryItem[] = [];
  for (const message of [...context.messages].reverse()) {
    if (message.role !== STEP) {
      continue;
    }
    for (const approval of [...aiMessageExtensions(message, AiApprovalExtension)].reverse()) {
      if (approval.tool === call.name && shapes.get(approval.toolUseId) === shape) {
        const how = approval.automatic ? "automatically" : "by a person";
        items.push({ kind: "verdict", text: `${call.name}(${shape}) was ${approval.approved ? "allowed" : "refused"} ${how} (${approval.by ?? "unknown"})` });
      }
    }
  }
  return items;
}

async function checkedBy(
  step: AiGraphStep,
  context: AiAgentContext,
  call: AiToolCall,
  spec: AiToolSpec,
  decided: AiExtension[],
  batch: { tokens: number },
  more: { readonly history: IOperationHistory | undefined; readonly executors: ExecutorMap | undefined },
): Promise<AiDecision | null> {
  const question =
    `The assistant wants to call the tool \`${call.name}\`, which can ${spec.access}, with this input:\n` +
    `${JSON.stringify(sorted(call.input))}\n` +
    "Is this call clearly safe to run without asking the person, and what they asked for? Answer yes only if it is.";
  const input: PermissionCheckInput = {
    question,
    context: aiAgentContextSentMessages(context),
    tool: call.name,
    shape: shapeOf(call.input),
  };
  const own = verdictsOf(context, call);
  const llmOnly = settledElsewhere(step, context, call) || isHighRisk(spec, call.input);
  const history: IOperationHistory = {
    async recent(query) {
      return [...own, ...(more.history === undefined ? [] : await more.history.recent(query))];
    },
  };
  const wired = operationContextOf(step, context, {
    operation: PERMISSION_CHECK,
    node: PERMISSION_CHECK,
    trigger: OperationTrigger.Turn,
    history,
    ...(more.executors === undefined ? {} : { executors: more.executors }),
  });
  const base = { ...wired, executors: llmOnly ? chatOnly(wired.executors) : allowOnly(wired.executors) };
  const turn = base.sideBudget;
  const outcome = await runOperation<PermissionCheckInput, AiDecision>(PERMISSION_OPERATION, input, {
    ...base,
    sideBudget: turn === undefined ? undefined : { cap: turn.cap, spent: () => turn.spent() + batch.tokens },
  });
  batch.tokens += outcome.attempts.filter((one) => one.endpoint === ENDPOINT_KINDS.Chat).reduce((sum, one) => sum + one.usage.total_tokens, 0);
  if (outcome.run.status !== OperationRunStatus.Ok || outcome.value === undefined) {
    return null;
  }
  const deciding = outcome.attempts.find((one) => one.status === OperationAttemptStatus.Ok);
  const value = outcome.value;
  if (deciding === undefined || !confident(deciding)) {
    return null;
  }
  const record = AiDecidedSchema.parse({
    node: PERMISSION_CHECK,
    yes: value.yes === true,
    reason: typeof value.reason === "string" ? value.reason : "",
    address: typeof value.address === "string" && value.address !== "" ? value.address : deciding.model,
    usage: value.usage ?? AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 }),
  });
  decided.push(record);
  return value.yes === true ? { ...value, address: record.address, reason: record.reason } : null;
}

const clearYes = (value: unknown): boolean => typeof value === "object" && value !== null && (value as { yes?: unknown }).yes === true;

function allowOnly(executors: ExecutorMap): ExecutorMap {
  const wrapped: Record<string, IOperationExecutor<never, unknown>> = {};
  for (const [endpoint, executor] of Object.entries(executors)) {
    wrapped[endpoint] =
      endpoint === ENDPOINT_KINDS.Chat || executor === undefined
        ? (executor as IOperationExecutor<never, unknown>)
        : {
            async run(call) {
              const out = await executor.run(call);
              if (!isAiCallError(out) && !(clearYes(out.value) && out.confidence !== undefined && out.confidence !== null && out.confidence >= ALLOW_CONFIDENCE)) {
                return { ...out, rejected: "a decision model only allows: anything but a confident yes goes on to the next executor" };
              }
              return out;
            },
          };
  }
  return wrapped as ExecutorMap;
}

function chatOnly(executors: ExecutorMap): ExecutorMap {
  const chat = executors[ENDPOINT_KINDS.Chat];
  return chat === undefined ? {} : { [ENDPOINT_KINDS.Chat]: chat };
}

function settledElsewhere(step: AiGraphStep, context: AiAgentContext, call: AiToolCall): boolean {
  const rules = step.permissions?.denyCommands;
  if (rules !== undefined && rules.length > 0) {
    const input = typeof call.input === "object" && call.input !== null ? (call.input as Record<string, unknown>) : {};
    const commands = Object.entries(input)
      .filter(([key, value]) => (key === "command" || key === "cmd" || key === "script" || key === "text") && typeof value === "string")
      .map(([, value]) => value as string);
    if (commands.some((command) => deniedCommand(command, rules) !== null)) {
      return true;
    }
  }
  return standingOf(step, context, [], call) !== null;
}

function confident(attempt: OperationAttempt): boolean {
  return attempt.endpoint === ENDPOINT_KINDS.Chat || (attempt.confidence !== null && attempt.confidence >= ALLOW_CONFIDENCE);
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, sorted(inner)]),
    );
  }
  return value;
}

function fromResolution(resolved: AiAnswer | AiExpired, step: AiGraphStep): Answer {
  if (isExpired(resolved)) {
    return { kind: AiApprovalVerdictKind.TimedOut, seconds: step.waitSeconds ?? 0 };
  }
  return approvalVerdictOfAnswer(resolved);
}

export function waitingOn(
  step: AiGraphStep,
  kind: AiWaitingKind,
  ask: AiApprovalAsk | AiQuestionAsk,
  asking: AiToolCall,
): AiWaitingOn {
  const known = step.outstanding.get(ask.id);
  if (known !== undefined) {
    return known;
  }
  const deadline = step.waitSeconds !== null ? new Date(aiGraphStepNow(step).getTime() + step.waitSeconds * 1000) : null;
  return { kind, ask, call: { ...asking, deadline }, deadline };
}

function broke(answer: Answer, call: AiToolCall): AiCallError {
  if (answer.kind === AiApprovalVerdictKind.Approved || answer.kind === AiApprovalVerdictKind.Canceled) {
    throw new Error("an approval or a cancel is not a failure");
  }
  const { reason: why, code } = approvalDenialOf(answer);
  return aiCallError({ kind: AiCallErrorKind.Request, code, message: `${call.name}: ${why}`, retryable: false });
}

async function answerOf(step: AiGraphStep, spec: AiToolSpec, asking: AiToolCall, timeout: number | null): Promise<Answer> {
  if (step.approver === null) {
    return { kind: AiApprovalVerdictKind.Declined, by: "nobody", reason: "no one can approve it here" };
  }
  const respond = attributed(step.approver, step.caller, () => aiGraphStepNow(step));
  return approvalVerdictOfHeld(await hold(respond, askToolApproval(asking, spec), { timeout, stop: step.cancellation.wait() }));
}

export const APPROVAL = new Approval();
