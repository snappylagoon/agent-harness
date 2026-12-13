/**
 * `approval`: each call is allowed, refused or asked about, by the run's permissions; a person answers what is asked.
 *
 * **The permissions decide first** (`tools/Permissions`, as Claude Code's): a deny rule refuses the call (the model is
 * told, the loop goes on); an allow rule, an autonomous run, `bypass_permissions` or `autoApprove` lets it run, recorded
 * `automatic`; under `auto` the permission check (the `permission.check` operation: one `runOperation`, its executor chain and one
 * `operation.*` event, recorded as an `AiDecided` so it is counted) allows what it judges safe and asks about the rest; a `read` no rule names runs as it always has. What is left
 * is asked, unless a standing yes (for the turn, for the session) already covers it.
 *
 * With `approvals.onDeny: tell_model` a person's no, or no answer in time, answers the call with the denial and the
 * person's words, and the loop goes on, as a Strands run did; unset, it ends the turn as below.
 *
 * The hold: while the person is there, the loop waits on them (`core/ask`'s `hold`), one call at a time, in call order. The
 * person is `step.approver`. Each pending call whose tool needs approval is asked about, for its exact input:
 *
 * - `tool.approval_requested` when the wait begins (the call, its access, its deadline), then
 * - `tool.approval_accepted`: the call is `replied`, recorded as one `AiApproval`, for `run tools` to dispatch; or
 * - `tool.approval_denied` and `tool.result`: the call is `denied`, and **the turn stops** there (the node is `canceled`,
 *   with who declined and why as its reason). Nothing of the batch runs, and the closer answers the calls still open.
 *
 * Nobody answering within `step.approvalTimeout` is a denial by `timeout`, and an approver that throws is a denial by
 * `approver`: neither is a person's choice, so both end the turn `failed` (`approval_timeout` / `approver_failed`).
 *
 * A cancel while the person decides ends the wait at once (`canceled`), keeping the decisions already made. Without a
 * person to ask, the tools that need approval are never offered (`start`). Asking the model's questions is `ask`'s, which
 * runs after this node.
 *
 * **Suspending.** With `wait.suspend` on, a call nobody here can answer in time is not denied: with no approver the node
 * does not hold at all, and with one it holds for `approvalTimeout` first. Every outstanding approval of the batch is then
 * listed (`tool.approval_requested` for each not yet asked) and the node returns `suspended`, with the decisions already
 * made recorded. `AiAgent.resume` enters this node again with what arrived (`step.resolutions`): an answer or an expiry
 * takes the place of the hold and everything after it is the same, so a resolved approval records, announces and ends the
 * turn exactly as a held one does.
 */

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
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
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
/** The node name an `auto` judgement is recorded under. */
export const PERMISSION_CHECK = OPERATIONS["permission.check"].id;

/** What came of asking: a person's answer for the call's exact input, or why there is none (`tools/ApprovalVerdict.ts`). */
type Answer = AiApprovalVerdict;


/** Whether a resumed turn's resolution is an expiry (`AiExpired`) and not a person's answer. */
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
    // asks nobody here can answer in time: the turn suspends on all of them at once
    const waiting: AiWaitingOn[] = [];
    // what this batch's checks have spent, over what the context holds: the allowance counts them as they are made
    const batch = { tokens: 0 };
    const recorded = (): AiMessage[] => (decided.length > 0 ? [stepMessage(decided)] : []);

    const listed = aiAgentContextCalls(input.context);
    // `pre_tool_use`, side by side for the batch, before anything decides a call; a call already asked about is not gated again
    const pre = await preToolUse(step, listed, (call, spec) => {
      const id = askToolApproval(call, spec).id;
      return step.outstanding.has(id) || step.resolutions.has(id);
    });
    for (const asked of listed) {
      const spec = step.toolset.specs.get(asked.name);
      if (asked.state !== C.Pending || spec === undefined) {
        // a tool that is not enabled is denied by the runtime, without running
        continue;
      }
      const gated = pre.get(asked.toolUseId);
      if (gated !== undefined && gated.kind === "block") {
        // the model reads the refusal and the loop goes on
        decided.push(AiToolErroredSchema.parse({ toolUseId: asked.toolUseId, error: gated.error }));
        const blocked = aiToolCallMoved(asked, C.Denied, { decidedBy: "hook", resolvedAt: aiGraphStepNow(step), error: gated.error });
        await emitEvent(step, AiToolResultEvent, { call: blocked, why: gated.error.message });
        continue;
      }
      // a hook's `ask`: the call takes the approval route even when the tool would not ask
      const forced = gated !== undefined && gated.ask;
      let call = asked;
      if (gated !== undefined && gated.input !== null) {
        decided.push(AiToolInputModifiedSchema.parse({ toolUseId: asked.toolUseId, input: gated.input }));
        call = { ...asked, input: gated.input };
      }
      // a command rule (`denyCommands`) refuses a shell call before anything else decides it, in every mode
      const commands = shellCommandsOf(spec, call.input);
      const ruled = commands.map((command) => deniedCommand(command, step.permissions?.denyCommands)).find((rule) => rule !== null);
      if (ruled !== undefined && ruled !== null) {
        await refused(step, call, decided, `rule:command:${ruled}`, commandRefusal(ruled));
        continue;
      }
      // the `read_only` shell profile: a command that does not plainly read is refused, in every mode; nobody is asked
      const readOnly = step.permissions?.shellProfile === AiShellProfile.ReadOnly && commands.length > 0;
      if (readOnly) {
        const unread = commands.find((command) => classifyCommand(command, { readOnlyGh: true }).risk !== "safe");
        if (unread !== undefined) {
          await refused(step, call, decided, "rule:profile:read_only", profileRefusal(unread));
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
      // a file tool working in a folder the person gave with full access, or a read-only shell command: nobody is asked (a deny rule above
      // still wins, and so does an ask rule the person wrote)
      const askRule = verdict.verdict === "ask" && verdict.by.startsWith("rule:");
      if (verdict.verdict !== "allow" && !forced && !askRule && (readOnly || step.tools?.unasked?.({ tool: call.name, input: call.input, allow: step.permissions?.allow ?? [], conversationId: input.context.conversationId }) === true)) {
        await automatic(step, call, decided, "policy:full_folder", `${call.name} needs no asking here: a read-only shell command, or a folder given with full access`);
        continue;
      }
      // a shell command that is plainly risky is not put to the check, whatever model it would ask: a person is asked (`ShellRisk.ts`)
      const risky = commands.some((command) => classifyCommand(command).risk === "risky");
      if (verdict.verdict === "check" && !forced && !risky) {
        // the check is a side call, one `runOperation`: with the turn's allowance for the LLM leg spent, or on any failure, it
        // decides nothing and a person is asked (the failed run is on its `operation.failed` event, status `escalated`)
        const checked = await checkedBy(step, input.context, call, spec, decided, batch, { history: this.history, executors: this.executors });
        if (checked !== null) {
          await automatic(step, call, decided, `auto:${checked.address}`, checked.reason);
          continue;
        }
      }
      const standing = forced ? null : standingOf(step, input.context, decided, call);
      if (standing !== null) {
        // nobody is asked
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
      // every outstanding approval of the batch is listed, so a person can answer them in one visit
      return AiNodeOutput.suspended(waiting, recorded());
    }
    return AiNodeOutput.success(recorded());
  }
}

/**
 * Ask for one call's approval. The node's output when that ends the turn; none to go on to the next call (the call is
 * decided, or it is added to `waiting` because the turn will suspend on it).
 *
 * A resume brings the answer (`step.resolutions`): it takes the place of the hold, and everything after it is the same, so
 * a resolved ask records, announces and ends the turn exactly as a held one does.
 */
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
      // the hooks answer before a person is asked: `allow` approves (automatic), `block` denies; `ask` and `defer` go on
      const hooked = await permissionRequest(step, call, spec, ask, deadline);
      if (hooked !== null && hooked.kind === "allow") {
        await automatic(step, call, decided, "auto:hook", hooked.reason);
        return null;
      }
      if (hooked !== null) {
        await refused(step, call, decided, hooked.by, hooked.reason, AiErrorCode.HookBlocked);
        return null;
      }
      // asked again after a resume is the same ask: it is announced once
      await emitEvent(step, AiToolApprovalRequestedEvent, {
        call: asking,
        access: spec.access,
        askId: ask.id,
        accessReason: spec.accessReason,
      });
    }
    if (step.suspend && step.approver === null) {
      // nobody here to hold for: the answer comes later, from anywhere
      waiting.push(waitingOn(step, "approval", ask, asking));
      return null;
    }
    answer = await answerOf(step, spec, asking, timeout);
    if (answer.kind === AiApprovalVerdictKind.TimedOut && step.suspend) {
      // the hold ran out: wait without a process instead of denying
      waiting.push(waitingOn(step, "approval", ask, asking));
      return null;
    }
  }
  if (answer.kind === AiApprovalVerdictKind.Canceled) {
    // the closer answers it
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
  if (step.onDeny === "tell_model" && answer.kind !== AiApprovalVerdictKind.ApproverFailed) {
    // the model reads the no, and goes on
    return null;
  }
  if (answer.kind === AiApprovalVerdictKind.Declined) {
    // a person said no: they stopped the turn
    const declined = turnCause(AiCauseCode.ApprovalDeclined, `${by} declined the call to ${call.name}: ${why}`, {
      source: "node:approval",
      detail: { by, tool: call.name, reason: why },
    });
    return AiNodeOutput.canceled(`approval declined by ${by}: ${why}`, { messages: recorded(), cause: declined });
  }
  // nobody answered, or the hold broke
  return AiNodeOutput.failed(broke(answer, call), recorded());
}

/**
 * The approval of a call a person already said yes to for the turn or the session ("yes, and don't ask again"). It is
 * recorded like any other, `automatic`, so the record never has a gap.
 *
 * An approval is its giver's: with a caller, only the person who gave it is covered. A run with **no caller** (a headless
 * one) honours any standing approval on the record, whoever gave it; do not rely on the per-giver check where there is none.
 */
function standingOf(
  step: AiGraphStep,
  context: AiAgentContext,
  decided: readonly AiExtension[],
  call: AiToolCall,
): AiApproval | null {
  // a yes given to an earlier call of this very batch counts
  const now = decided.length > 0 ? [stepMessage(decided)] : [];
  const who = step.caller !== null ? step.caller.id : null;
  const approved = standingApproval([...context.messages, ...now], [...context.turn.messages, ...now], call.name, who);
  if (approved === null) {
    // an approval is its giver's: another person continuing the conversation is asked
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

/** What the model is told of a shell command the `read_only` profile refused. */
function profileRefusal(command: string): string {
  const shown = command.length > 120 ? `${command.slice(0, 120)}...` : command;
  return (
    `Refused by the read_only shell profile: \`${shown}\` is not a read command. This agent may only run commands that read ` +
    "(ls, cat, rg, git log, git status, git diff, gh pr view, gh issue list and the like), never ones that write, delete, install or reach a network. " +
    "Carry on with read commands, or say what you could not do."
  );
}

/** A call the permissions let run unasked: recorded `automatic`, with what allowed it. */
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

/** A call a deny rule refuses: answered with the refusal, which the model reads, and the loop goes on. */
async function refused(
  step: AiGraphStep,
  call: AiToolCall,
  decided: AiExtension[],
  by: string,
  reason: string,
  code: string = AiErrorCode.DeniedByRule,
): Promise<void> {
  decided.push(AiApprovalSchema.parse({ toolUseId: call.toolUseId, approved: false, by, reason, tool: call.name }));
  const denied = aiToolCallMoved(call, C.Denied, {
    decidedBy: by,
    resolvedAt: aiGraphStepNow(step),
    error: AiToolErrorSchema.parse({ kind: AiToolErrorKind.Denied, code, message: reason, retryable: false }),
  });
  await emitEvent(step, AiToolApprovalDeniedEvent, { call: denied, decidedBy: by, reason });
  await emitEvent(step, AiToolResultEvent, { call: denied, why: reason });
}

/** What an executor that is not a text model must be sure of before its yes lets a call run unasked. */
export const ALLOW_CONFIDENCE = 0.97;

/**
 * The permission check, as an operation. It answers allow (`yes`) or ask (anything else); it never denies. Only a yes that
 * is a boolean is a decision: a value of an unknown label never is, and `runOperation` never counts an error, a timeout, an
 * abstention, a low confidence, a shadow entry or a spent allowance as one. A chain that decides nothing is `escalated`: a person.
 */
export const PERMISSION_OPERATION: OperationDefinition<PermissionCheckInput, AiDecision> = {
  id: PERMISSION_CHECK,
  required: false,
  escalates: true,
  accepts: (value) => typeof value === "object" && value !== null && typeof (value as { yes?: unknown }).yes === "boolean",
  // the digest names the tool and the shape of its input, never the input itself
  digestOf: (input) => ({ tool: input.tool, shape: input.shape }),
};

/** The top-level keys of a call's input, in order: what makes two calls of a tool the same shape. */
function shapeOf(input: unknown): string {
  return typeof input === "object" && input !== null && !Array.isArray(input) ? Object.keys(input).sort().join(",") : typeof input;
}

/** The earlier verdicts on this tool and input shape that are on the record, newest first: what the check is told besides the question. */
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

/**
 * `auto` mode's judgement of one call: the decision when it is a yes, none to ask a person (a no, or a check that could not
 * answer). It is recorded as an `AiDecided`, so what it cost is counted beside the turn's own spend.
 *
 * The side-call allowance applies to the LLM leg alone (`runOperation`): what the batch's earlier checks spent counts with what
 * the context holds. A run that did not decide anything is never an approval; it is on its `operation.*` event.
 */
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
  // the decision model is never consulted for a call that something else already settled, or that is high-risk: only the LLM leg runs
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
    // an error, a timeout, an unknown label, a low confidence, an abstention, a spent allowance, a disabled operation, a
    // cancel (the hold after it asks no one): never an approval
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

/**
 * Every executor but the chat one may only contribute an allow: a confident yes (at or above `ALLOW_CONFIDENCE`). A no, a yes with a low or
 * missing confidence and any other value is no answer (an `invalid_output` error), so the run goes on to the next entry, and when none
 * decides, to a person. A decision model's answer is never a deny, and never ends the chain except by allowing.
 */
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

/** The executors with only the chat one: a chain entry of another endpoint is then passed over. */
function chatOnly(executors: ExecutorMap): ExecutorMap {
  const chat = executors[ENDPOINT_KINDS.Chat];
  return chat === undefined ? {} : { [ENDPOINT_KINDS.Chat]: chat };
}

/**
 * Whether something other than the check already settled the call: a command rule names it (`denyCommands`), or a standing approval
 * covers it. (A deny rule, a hook, an ask rule and `full_folder` are decided before the check is reached.) A decision model has
 * nothing to add to such a call.
 */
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

/** A text model's yes carries no confidence; any other executor's must reach `ALLOW_CONFIDENCE`, whatever its entry's floor. */
function confident(attempt: OperationAttempt): boolean {
  return attempt.endpoint === ENDPOINT_KINDS.Chat || (attempt.confidence !== null && attempt.confidence >= ALLOW_CONFIDENCE);
}

/** `value` with its keys in order, as `json.dumps(sort_keys=True)` writes it. */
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

/** What the hold would have said, for what a resume brought: the person's yes or no, or a deadline that passed. */
function fromResolution(resolved: AiAnswer | AiExpired, step: AiGraphStep): Answer {
  if (isExpired(resolved)) {
    return { kind: AiApprovalVerdictKind.TimedOut, seconds: step.waitSeconds ?? 0 };
  }
  return approvalVerdictOfAnswer(resolved);
}

/**
 * What the turn waits on for `ask`: as it already did (its deadline is from the first suspension, not this one), or new,
 * with the agent's deadline from now.
 */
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

/** The turn's error when no person decided: an operational failure, to alert on. */
function broke(answer: Answer, call: AiToolCall): AiCallError {
  if (answer.kind === AiApprovalVerdictKind.Approved || answer.kind === AiApprovalVerdictKind.Canceled) {
    throw new Error("an approval or a cancel is not a failure");
  }
  const { reason: why, code } = approvalDenialOf(answer);
  return aiCallError({ kind: AiCallErrorKind.Request, code, message: `${call.name}: ${why}`, retryable: false });
}

/**
 * The person's decision, or why there is none: a cancel came first, the time ran out, or the approver threw. A hold never
 * outlasts a cancel.
 */
async function answerOf(step: AiGraphStep, spec: AiToolSpec, asking: AiToolCall, timeout: number | null): Promise<Answer> {
  if (step.approver === null) {
    // only a graph that skipped `start`'s withholding gets here
    return { kind: AiApprovalVerdictKind.Declined, by: "nobody", reason: "no one can approve it here" };
  }
  const respond = attributed(step.approver, step.caller, () => aiGraphStepNow(step));
  return approvalVerdictOfHeld(await hold(respond, askToolApproval(asking, spec), { timeout, stop: step.cancellation.wait() }));
}

export const APPROVAL = new Approval();
