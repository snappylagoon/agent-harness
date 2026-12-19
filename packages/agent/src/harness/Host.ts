/**
 * The host of a turn that does not run our graph: what we give the harness, and what we answer when it asks.
 *
 * Shared by every harness that runs its own loop, a coding CLI and an in-process agent SDK alike. Three kinds of things cross to us:
 *
 * | It does | We answer | Through |
 * |---|---|---|
 * | calls a tool of ours | run it with the agent's runtime, enabled tools and timeouts | `call` |
 * | asks before it runs a tool that could change something | put an **approval ask** (`askToolApproval`) to a person, for the exact input | `approve` |
 * | calls `ask_user_question` | put the **questions** to a person; their answer is the tool's result | `question` |
 *
 * All three reach the turn as signals (what a person was asked and what they said), so `drive` makes the same events, records and
 * spend as for our own loop. **Nothing here knows how the harness reaches us**: a CLI is served over an MCP endpoint
 * (`cli/Host.ts`), an SDK calls us in process. A tool of ours that needs a person's yes is put to the person *here* whatever the
 * harness does (`call` refuses one that was not approved), so the gate does not depend on a vendor's defaults.
 *
 * **A question about a call waits for the call.** A harness may ask about a call before it has reported it, and a call exists only
 * once its message is whole, so what a person is asked and says is held (`stash`) until the harness says the call exists (`release`).
 */

import { AiApprovalDuration, AiHoldAnswered, AiHoldBroke, AiHoldExpired, AiHoldStopped, hold } from "@agent-harness/core/ask/index";
import type { AiAnswer, AiApprovalAsk, AiQuestionAsk } from "@agent-harness/core/ask/index";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";
import { AiNotAnswerable, askToolApproval, attributed, autoApproved } from "../tools/Approval";
import {
  APPROVAL_NOT_APPROVED,
  AiApprovalVerdictKind,
  approvalDenialOf,
  approvalVerdictOfHeld,
} from "../tools/ApprovalVerdict";
import { AiErrorCode, assertNever } from "@agent-harness/core";
import { ASK_USER_QUESTION, AiAskInputInvalid, answerResult, askUserQuestion } from "../tools/Ask";
import { AiToolCallSchema } from "../tools/Call";
import { denied, refusal } from "../tools/Commands";
import {
  AiToolAccess,
  AiToolErrorKind,
  AiToolInvocationSchema,
  AiToolSpecSchema,
  aiToolCompleted,
  aiToolError,
  aiToolFailed,
  aiToolSpecNeedsApproval,
} from "../tools/Contract";
import type { AiToolCompleted, AiToolFailed, AiToolSpec } from "../tools/Contract";
import { invokeSafely } from "../tools/Execution";
import type { AiPermissionSettings } from "../tools/Permissions";
import { AiPermissionMode, aiPermissionSettingsEffectiveMode, commandLinesOf, verdictFor } from "../tools/Permissions";
import type { AiToolApprovalRequest, AiToolApprovalVerdict } from "../tools/Serve";
import { AiCauseCode, causeOfError, safeCause, turnCause } from "../records/Cause";
import type { AiAgentContext } from "../records/Context";
import { standingApproval } from "../records/Messages";
import { AiTurnOutcome } from "../records/Outcome";
import { AsyncQueue } from "./Queue";
import type { IAiHarnessServices } from "./Services";
import {
  aiApprovalAsked,
  aiApprovalDecided,
  aiHarnessEnd,
  aiQuestionAnswered,
  aiQuestionAsked,
  aiQuestionExpired,
  aiToolStarted,
} from "./Signals";
import type { AiHarnessEnd, AiHarnessSignal } from "./Signals";

/** The CLI's own tools that cannot change anything: pre-allowed. Every other built-in tool asks first. */
export const READ_ONLY_BUILTINS: ReadonlySet<string> = new Set([
  "Read",
  "Grep",
  "Glob",
  "LS",
  "NotebookRead",
  "read",
  "grep",
  "find",
  "ls",
]);

/**
 * The CLIs' shells (Claude Code's `Bash`, Pi's `bash`) and the input naming the command each runs: with command rules
 * (`permissions.denyCommands`) a call of one is put to `approve` (never pre-allowed), which refuses a command a rule names
 * and lets any other run at once, nobody asked, autonomous turns included (`tools/Commands.ts`).
 */
export const SHELL_BUILTINS: Readonly<Record<string, string>> = { Bash: "command", bash: "command" };

/** What the host needs to know of a harness: what it calls our tools. */
export interface IAiToolNaming {
  cliTool(tool: string): string;
  plain(tool: string): string;
}

/** Who knows which calls exist yet: what a harness has reported of its messages (a normaliser). */
export interface IAiCallsKnown {
  flushFor(toolUseId: string): AiHarnessSignal[] | null;
}

/** A tool approval the CLI asked for, on its way to the turn. */
export type AiHostAsked = {
  readonly kind: "asked";
  readonly request: AiToolApprovalRequest;
  readonly spec: AiToolSpec;
  readonly ask: AiApprovalAsk;
  readonly deadline: Date | null;
};

export type AiHostDecided = {
  readonly kind: "decided";
  readonly request: AiToolApprovalRequest;
  readonly ask: AiApprovalAsk;
  readonly approved: boolean;
  readonly by: string;
  readonly reason: string;
  /** How long a yes holds for this tool. */
  readonly duration: AiApprovalDuration | null;
  /** Nobody was asked: the run allowed it. */
  readonly automatic: boolean;
  /** A no that stops the turn, or a hold that broke. */
  readonly ends: AiHarnessEnd | null;
};

export type AiHostQuestionAsked = {
  readonly kind: "question_asked";
  readonly toolUseId: string;
  readonly ask: AiQuestionAsk;
  readonly deadline: Date | null;
};

export type AiHostQuestionAnswered = {
  readonly kind: "question_answered";
  readonly toolUseId: string;
  readonly ask: AiQuestionAsk;
  readonly answer: AiAnswer;
};

export type AiHostQuestionExpired = {
  readonly kind: "question_expired";
  readonly toolUseId: string;
  readonly ask: AiQuestionAsk;
  readonly seconds: number;
};

export type AiHostQuestionBroke = {
  readonly kind: "question_broke";
  readonly toolUseId: string;
  readonly ends: AiHarnessEnd;
};

/** What the host puts in its inbox for the turn: what a person was asked, and what they said. */
export type AiHostItem =
  | AiHostAsked
  | AiHostDecided
  | AiHostQuestionAsked
  | AiHostQuestionAnswered
  | AiHostQuestionExpired
  | AiHostQuestionBroke;

/** The time on a monotonic clock, in seconds: a person's wait is measured with it, never with the turn's `Clock`. */
function monotonicSeconds(): number {
  return performance.now() / 1000;
}

/** One turn's host: our tools run, a person asked, and what was asked kept for the turn. No transport. */
export class AiHost {
  readonly builtins: readonly string[];

  /** Built-ins that are the harness's own and never asked about. */
  readonly screened: ReadonlySet<string>;

  readonly canAsk: boolean;

  private readonly effectiveMode: AiPermissionMode;

  private readonly bypass: boolean;

  /** A call may be put to our endpoint: a person answers it, the run's policy does, or the command rules do. */
  readonly canDecide: boolean;

  /** The built-ins an ask rule names. */
  readonly ruled: ReadonlySet<string>;

  readonly preallowed: ReadonlySet<string>;

  /** What the harness is offered: our tools, and the questions when a person can answer them. */
  protected readonly offeredTools: Map<string, AiToolSpec>;

  protected readonly specs: Map<string, AiToolSpec>;

  protected readonly asks: Set<string>;

  readonly inbox = new AsyncQueue<unknown>({ name: "harness_inbox" });

  private holds = 0;

  private holdSince = 0;

  private heldSeconds = 0;

  // a yes a person gave for a duration, by tool: the record's first, then this turn's as they come
  private readonly approvals = new Map<string, readonly [AiApprovalDuration, string]>();

  protected readonly commandRules: readonly string[];

  private readonly questions: boolean;

  // the calls a person said yes to, by id, with the tool and the exact input they saw: the endpoint runs no other
  private readonly approved = new Map<string, readonly [string, string]>();

  private readonly waiting = new Map<string, AiHostItem[]>();

  private readonly conversationId: string | null;

  constructor(
    private readonly naming: IAiToolNaming,
    private readonly step: IAiHarnessServices,
    builtins: readonly string[] = [],
    options: { allowed?: readonly string[]; context?: AiAgentContext | null } = {},
  ) {
    const allowed = options.allowed ?? [];
    const who = step.caller !== null ? step.caller.id : null;
    const context = options.context ?? null;
    this.conversationId = context?.conversationId ?? null;
    if (context !== null) {
      for (const tool of new Set([...step.toolset.specs.keys(), ...builtins])) {
        const found = standingApproval(context.messages, context.turn.messages, tool, who);
        if (found !== null) {
          this.approvals.set(tool, [(found.duration || "once") as AiApprovalDuration, found.by ?? "someone"]);
        }
      }
    }
    this.builtins = [...builtins];
    this.commandRules = step.permissions?.denyCommands ?? [];
    // the shells whose every call is checked against the command rules (`approve`): none without rules
    this.screened =
      this.commandRules.length > 0 ? new Set(this.builtins.filter((t) => t in SHELL_BUILTINS)) : new Set<string>();
    this.canAsk = step.approver !== null;
    this.canDecide = this.canAsk || step.autoApprove !== null || this.screened.size > 0;
    const ours = new Map([...step.toolset.specs].filter(([, spec]) => spec.location !== "client"));
    // the turn's ask rules (`permissions.ask`) win over what runs unasked, as in our own loop, when a person can be
    // asked: a built-in the coding turn allows, a read-only one, or a tool of ours
    const everything = new Map<string, AiToolSpec>([...ours, ...this.builtins.map((t) => [t, builtinSpec(t)] as const)]);
    this.ruled = new Set(
      [...everything]
        .filter(([, spec]) => this.canAsk && askedByRule(spec, step.permissions))
        .map(([name]) => name),
    );
    this.preallowed = new Set(
      allowed.filter((t) => this.builtins.includes(t) && !this.ruled.has(t) && !this.screened.has(t)),
    );
    this.questions = step.toolset.specs.has(ASK_USER_QUESTION) && step.approver !== null;
    const questionSpec = step.toolset.specs.get(ASK_USER_QUESTION);
    this.offeredTools = new Map([...ours, ...(this.questions && questionSpec !== undefined ? [[ASK_USER_QUESTION, questionSpec] as const] : [])]);
    this.specs = new Map([
      ...ours,
      ...this.builtins
        .filter((t) => this.ruled.has(t) || !(READ_ONLY_BUILTINS.has(t) || this.preallowed.has(t)))
        .map((t) => [t, builtinSpec(t)] as const),
    ]);
    const effectiveMode = step.permissions ? aiPermissionSettingsEffectiveMode(step.permissions) : AiPermissionMode.Manual;
    const autonomous = effectiveMode === AiPermissionMode.Autonomous;
    const bypass = autonomous || effectiveMode === AiPermissionMode.Bypass;
    this.effectiveMode = effectiveMode;
    this.bypass = bypass;
    // In Full access (`bypass_permissions`) or `autonomous` mode, tools run without asking (explicit `ask` rules
    // still hold in `bypass_permissions`, and `deny`/`denyCommands` rules still hold in every mode).
    this.asks = new Set(
      [...this.specs]
        .filter(
          ([name, spec]) =>
            (aiToolSpecNeedsApproval(spec) && !bypass) || (!autonomous && this.ruled.has(name)),
        )
        .map(([name]) => name),
    );
  }

  // ── before the harness starts ──────────────────────────────────────────────────

  /** The built-in tools that could change something, when nobody can approve a call: the harness is not started. */
  refusal(): string[] {
    if (this.canAsk || this.bypass) {
      return [];
    }
    return this.builtins.filter(
      (t) =>
        !(READ_ONLY_BUILTINS.has(t) || this.preallowed.has(t) || this.screened.has(t)) &&
        !autoApproved(builtinSpec(t), this.step.autoApprove, this.step.caller),
    );
  }

  /** Whether a call to this tool starts when its message is whole: not when a person is asked first, and not a question. */
  starts(name: string): boolean {
    return !this.asks.has(name) && name !== ASK_USER_QUESTION;
  }

  // ── while it runs: what a person was asked, held until its call exists ─────

  stash(item: AiHostItem): void {
    const id = callId(item);
    const list = this.waiting.get(id);
    if (list === undefined) {
      this.waiting.set(id, [item]);
    } else {
      list.push(item);
    }
  }

  /** The signals for what was asked about calls that now exist, and whether one of them ends the turn. */
  release(calls: IAiCallsKnown): [AiHarnessSignal[], boolean] {
    const out: AiHarnessSignal[] = [];
    for (const toolUseId of [...this.waiting.keys()]) {
      const made = calls.flushFor(toolUseId);
      if (made === null) {
        // the CLI has not printed that call yet
        continue;
      }
      out.push(...made);
      const stashed = this.waiting.get(toolUseId) ?? [];
      this.waiting.delete(toolUseId);
      for (const item of stashed) {
        out.push(...signalsFor(item));
        const ends = item.kind === "decided" || item.kind === "question_broke" ? item.ends : null;
        if (ends !== null) {
          out.push(ends);
          return [out, true];
        }
      }
    }
    return [out, false];
  }

  // ── the three things a harness asks of us ────────────────────────────────────

  async call(tool: string, args: Record<string, unknown>, toolUseId: string | null): Promise<AiToolCompleted | AiToolFailed> {
    if (tool === ASK_USER_QUESTION && this.questions) {
      return await this.question(args, toolUseId);
    }
    if (this.asks.has(tool)) {
      const refused = await this.unapproved(tool, args, toolUseId);
      if (refused !== null) {
        return refused;
      }
    }
    return await invoke(this.step, tool, args, toolUseId, this.conversationId);
  }

  /**
   * The endpoint is the gate of our own tools, whatever the CLI does: a CLI is asked to put each call that needs a yes to
   * us first, but one may run it without (Claude Code did, on Sonnet 5.5), so a call that has not been approved is put to
   * the person here, and does not run on anything but a yes.
   */
  private async unapproved(tool: string, args: Record<string, unknown>, toolUseId: string | null): Promise<AiToolFailed | null> {
    if (toolUseId !== null) {
      const known = this.approved.get(toolUseId);
      if (known !== undefined && known[0] === tool && known[1] === canonical(args)) {
        return null;
      }
    }
    if (toolUseId === null) {
      // nothing to attach the approval to, so there is nothing to approve
      return notApproved("the CLI did not say which call this is, so it cannot be approved");
    }
    const verdict = await this.approve({ toolName: this.naming.cliTool(tool), input: args, toolUseId });
    return verdict.allow ? null : notApproved(verdict.message ?? "not approved");
  }

  /** The seconds this turn has spent waiting for a person (an open wait counts as it goes). */
  held(): number {
    return this.heldSeconds + (this.holds > 0 ? monotonicSeconds() - this.holdSince : 0);
  }

  /** Runs `run` as a hold on the CLI while a person decides: its time is counted, so a deadline can leave it out. */
  private async holding<R>(run: () => Promise<R>): Promise<R> {
    this.holds += 1;
    if (this.holds === 1) {
      this.holdSince = monotonicSeconds();
    }
    try {
      return await run();
    } finally {
      this.holds -= 1;
      if (this.holds === 0) {
        this.heldSeconds += monotonicSeconds() - this.holdSince;
      }
    }
  }

  /** The CLI called `ask_user_question`: the questions go to a person, and what they answer is the tool's result. */
  async question(args: Record<string, unknown>, toolUseId: string | null): Promise<AiToolCompleted | AiToolFailed> {
    return await this.holding(async () => {
      const step = this.step;
      // a call needs an id to be checked, even when the CLI gave none
      const ident = toolUseId || step.ids();
      const call = AiToolCallSchema.parse({
        callId: ident,
        toolUseId: ident,
        step: 0,
        name: ASK_USER_QUESTION,
        input: args,
        sourceMessageId: "cli",
        sourceContentIndex: 0,
      });
      let ask: AiQuestionAsk;
      try {
        ask = askUserQuestion(call);
      } catch (error) {
        if (error instanceof AiAskInputInvalid) {
          // the model reads what is wrong, and may ask again, corrected
          return aiToolFailed(error.error);
        }
        throw error;
      }
      if (!toolUseId) {
        // the CLI did not say which of its calls this is: nothing to attach the question to
        return unattributed();
      }
      const approver = step.approver;
      if (approver === null) {
        throw new Error("a question is put only when a person can answer it");
      }
      const timeout = step.askTimeout;
      const deadline = timeout !== null ? new Date(step.clock.now().getTime() + timeout * 1000) : null;
      this.inbox.put({ kind: "question_asked", toolUseId, ask, deadline } satisfies AiHostQuestionAsked);
      const held = await hold(attributed(approver, step.caller, () => step.clock.now()), ask, {
        timeout,
        stop: step.cancellation.wait(),
      });
      if (held instanceof AiHoldBroke && held.error instanceof AiNotAnswerable) {
        // the model is told; the turn goes on
        return aiToolFailed(
          aiToolError(AiToolErrorKind.Denied, "not_answerable", "no one here can answer questions", false),
        );
      }
      if (held instanceof AiHoldAnswered) {
        this.inbox.put({ kind: "question_answered", toolUseId, ask, answer: held.answer } satisfies AiHostQuestionAnswered);
        return aiToolCompleted(answerResult(ask, held.answer));
      }
      if (held instanceof AiHoldExpired) {
        this.inbox.put({ kind: "question_expired", toolUseId, ask, seconds: held.seconds } satisfies AiHostQuestionExpired);
        return aiToolFailed(
          aiToolError(
            AiToolErrorKind.Timeout,
            "question_expired",
            `the person did not answer in ${held.seconds} s; no answer was filled in`,
            false,
          ),
        );
      }
      if (held instanceof AiHoldBroke) {
        const ends = failedEnd(AiErrorCode.AskFailed, `${ASK_USER_QUESTION}: the question hold failed: ${describeError(held.error)}`);
        this.inbox.put({ kind: "question_broke", toolUseId, ends } satisfies AiHostQuestionBroke);
        return aiToolFailed(aiToolError(AiToolErrorKind.Target, "ask_failed", "the form failed", false));
      }
      // the turn was canceled while the person decided; the cancel is the turn's to settle
      return aiToolFailed(aiToolError(AiToolErrorKind.Denied, "canceled", "the turn was canceled", false));
    });
  }

  /**
   * Who allowed the call and why, when nobody needs to be asked: the run's allow-list, its `autoApprove`, or a yes given
   * earlier.
   */
  private allowed(spec: AiToolSpec, tool: string): [string, string] | null {
    const step = this.step;
    if (this.effectiveMode === AiPermissionMode.Autonomous) {
      return ["mode:autonomous", "an autonomous run never asks"];
    }
    if (!this.ruled.has(tool) && this.effectiveMode === AiPermissionMode.Bypass) {
      return ["mode:bypass_permissions", "permissions are bypassed for this run"];
    }
    if (this.preallowed.has(tool)) {
      return ["policy:allowed", `${tool} runs unasked in this run`];
    }
    if (!this.ruled.has(tool) && autoApproved(spec, step.autoApprove, step.caller)) {
      const level = step.autoApprove !== null ? step.autoApprove : "none";
      const who = step.caller !== null ? step.caller.id : "nobody";
      return ["policy:auto_approve", `${spec.access} is allowed up to ${level} for ${who}`];
    }
    const approved = this.approvals.get(tool);
    if (approved !== undefined) {
      return [approved[1], `approved for the ${approved[0]} by ${approved[1]}`];
    }
    return null;
  }

  /** The CLI asks whether it may run a tool: a person is asked, for the exact input, and the answer is the CLI's. */
  async approve(request: AiToolApprovalRequest): Promise<AiToolApprovalVerdict> {
    return await this.holding(async () => {
      const step = this.step;
      const plain = this.naming.plain(request.toolName);
      const spec = this.specs.get(plain) ?? builtinSpec(plain);
      const call = AiToolCallSchema.parse({
        callId: request.toolUseId,
        toolUseId: request.toolUseId,
        step: 0,
        name: plain,
        input: request.input,
        sourceMessageId: "cli",
        sourceContentIndex: 0,
      });
      const ask = askToolApproval(call, spec);
      const remember = (): void => {
        this.approved.set(request.toolUseId, [plain, canonical(request.input)]);
      };
      const shellLines =
        plain in SHELL_BUILTINS || plain === "execute"
          ? commandLinesOf(request.input)
          : [];
      const deniedRule =
        this.commandRules.length > 0
          ? shellLines.map((line) => denied(line, this.commandRules)).find((rule): rule is string => rule !== null) ?? null
          : null;
      if (deniedRule !== null) {
        const why = refusal(deniedRule);
        this.inbox.put(decidedItem(request, ask, false, `rule:${deniedRule}`, why, { automatic: true }));
        return { allow: false, message: why };
      }
      if (this.screened.has(plain) && !this.ruled.has(plain)) {
        // a shell: the command rules decide, nobody is asked
        const why = `${plain} runs: no command rule names it`;
        this.inbox.put(decidedItem(request, ask, true, "policy:command_rules", why, { automatic: true }));
        remember();
        return { allow: true, message: why };
      }
      const allowed = this.allowed(spec, plain);
      if (allowed !== null) {
        // nobody is asked: the run allows it
        const [by, why] = allowed;
        this.inbox.put(decidedItem(request, ask, true, by, why, { automatic: true }));
        remember();
        return { allow: true, message: why };
      }
      const approver = step.approver;
      if (approver === null) {
        return { allow: false, message: "no one can approve it here" };
      }
      const respond = attributed(approver, step.caller, () => step.clock.now());
      const timeout = step.approvalTimeout;
      const deadline = timeout !== null ? new Date(step.clock.now().getTime() + timeout * 1000) : null;
      this.inbox.put({ kind: "asked", request, spec, ask, deadline } satisfies AiHostAsked);
      const held = await hold(respond, ask, { timeout, stop: step.cancellation.wait() });
      const verdict = approvalVerdictOfHeld(held);
      let decided: AiHostDecided;
      switch (verdict.kind) {
        case AiApprovalVerdictKind.Canceled:
          // the cancel is the turn's to settle
          return { allow: false, message: "the turn was canceled" };
        case AiApprovalVerdictKind.Approved:
          decided = decidedItem(request, ask, true, verdict.by, verdict.reason, { duration: verdict.duration });
          break;
        case AiApprovalVerdictKind.Declined: {
          const { by, reason: why } = approvalDenialOf(verdict);
          decided = decidedItem(request, ask, false, verdict.by, verdict.reason, {
            ends: aiHarnessEnd(AiTurnOutcome.Canceled, {
              reason: `approval declined by ${by}: ${why}`,
              cause: turnCause(AiCauseCode.ApprovalDeclined, `${by} declined the call to ${plain}: ${why}`, {
                source: "harness.host",
                detail: { by, tool: plain, reason: why },
              }),
            }),
          });
          break;
        }
        case AiApprovalVerdictKind.TimedOut:
        case AiApprovalVerdictKind.ApproverFailed: {
          const { by, reason: why, code } = approvalDenialOf(verdict);
          decided = decidedItem(request, ask, false, by, why, { ends: failedEnd(code, `${plain}: ${why}`) });
          break;
        }
          default:
            return assertNever(verdict, "approval verdict");
      }
      this.inbox.put(decided);
      if (decided.approved) {
        remember();
        if (decided.duration === AiApprovalDuration.Turn || decided.duration === AiApprovalDuration.Session) {
          this.approvals.set(plain, [decided.duration, decided.by]);
        }
      }
      return { allow: decided.approved, message: decided.reason || APPROVAL_NOT_APPROVED };
    });
  }
}

function decidedItem(
  request: AiToolApprovalRequest,
  ask: AiApprovalAsk,
  approved: boolean,
  by: string,
  reason: string,
  options: { automatic?: boolean; ends?: AiHarnessEnd | null; duration?: AiApprovalDuration | null } = {},
): AiHostDecided {
  return {
    kind: "decided",
    request,
    ask,
    approved,
    by,
    reason,
    duration: options.duration ?? null,
    automatic: options.automatic ?? false,
    ends: options.ends ?? null,
  };
}

/** Which of the CLI's calls a stashed item is about. */
function callId(item: AiHostItem): string {
  return item.kind === "asked" || item.kind === "decided" ? item.request.toolUseId : item.toolUseId;
}

function notApproved(message: string): AiToolFailed {
  return aiToolFailed(aiToolError(AiToolErrorKind.Denied, "not_approved", message, false));
}

function unattributed(): AiToolFailed {
  return aiToolFailed(
    aiToolError(
      AiToolErrorKind.Target,
      "call_unidentified",
      "the CLI did not say which call this is, so the question cannot be asked",
      false,
    ),
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a stashed item is, as the turn is told of it: routed on what the person was asked. */
function signalsFor(item: AiHostItem): AiHarnessSignal[] {
  switch (item.kind) {
    case "question_asked":
      return [aiQuestionAsked(item.toolUseId, item.ask, item.deadline)];
    case "question_answered":
      return [aiQuestionAnswered(item.toolUseId, item.ask, item.answer)];
    case "question_expired":
      return [aiQuestionExpired(item.toolUseId, item.ask, item.seconds)];
    case "question_broke":
      return [];
    case "asked":
      return [aiApprovalAsked(item.ask, { deadline: item.deadline, toolUseId: item.request.toolUseId })];
    case "decided": {
      const out: AiHarnessSignal[] = [
        aiApprovalDecided(item.ask, item.approved, item.by, {
          reason: item.reason,
          duration: item.duration,
          toolUseId: item.request.toolUseId,
          automatic: item.automatic,
        }),
      ];
      if (item.approved) {
        // it runs only after a yes
        out.push(aiToolStarted(item.request.toolUseId));
      }
      return out;
    }
    default:
      return assertNever(item, "host item");
  }
}

/**
 * One call of ours, run by the agent's own runtime with its enabled tools, as the loop would run it. A harness cannot suspend,
 * so a deferred answer is a failure (`invokeSafely`). The call is the harness's own id for it when it gave one, so the
 * runtime's idempotency key is the id the transcript records; a harness that gave none gets a fresh one.
 */
async function invoke(
  step: IAiHarnessServices,
  tool: string,
  args: Record<string, unknown>,
  toolUseId: string | null = null,
  conversationId: string | null = null,
): Promise<AiToolCompleted | AiToolFailed> {
  // the turn being stopped gives the call up, as it does a call of the loop's own batch
  const abort = new AbortController();
  void step.cancellation.wait().then(() => abort.abort());
  const invocation = AiToolInvocationSchema.parse({
    callId: toolUseId || step.ids(),
    tool,
    input: args,
    enabled: step.toolset.enabled,
    caller: step.caller,
    signal: abort.signal,
    ...(conversationId ? { conversationId } : {}),
    ...(step.jobs ? { jobs: step.jobs } : {}),
    ...(step.delegates ? { delegates: step.delegates } : {}),
    ...(step.permissions ? { permissions: step.permissions } : {}),
  });
  return await invokeSafely(step.tools, invocation);
}

/** The input as one string, the same for the same arguments: what an approval is compared on. */
export function canonical(args: unknown): string {
  return JSON.stringify(sortKeys(args));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, sortKeys(inner)]),
    );
  }
  return value;
}

/** Whether one of the turn's ask rules names this tool (an autonomous turn asks nothing; a deny rule withholds it). */
function askedByRule(spec: AiToolSpec, permissions: AiPermissionSettings | null): boolean {
  const verdict = verdictFor(spec, permissions);
  return verdict.verdict === "ask" && verdict.by.startsWith("rule:");
}

/** A tool the CLI brings: it writes unless it is known not to, so a person approves each call. */
export function builtinSpec(name: string): AiToolSpec {
  return AiToolSpecSchema.parse({
    tool: AiToolSchema.parse({
      name,
      description: `The ${name} tool of the CLI.`,
      inputSchema: { type: "object" },
    }),
    access: READ_ONLY_BUILTINS.has(name) ? AiToolAccess.Read : AiToolAccess.Write,
  });
}

/** The turn ends `failed`, with a reason in words; its cause is read from `code` (`records/Cause.ts`). */
export function failedEnd(code: string, message: string): AiHarnessEnd {
  const error = aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
  return aiHarnessEnd(AiTurnOutcome.Failed, {
    error,
    cause: safeCause(() => causeOfError(error, { source: "harness.host" }), { where: "harness.host" }),
  });
}
