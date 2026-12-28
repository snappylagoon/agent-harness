
import { AiApprovalDuration, AiHoldAnswered, AiHoldBroke, AiHoldExpired, AiHoldStopped, hold } from "@agent-harness/core/Authoring";
import type { AiAnswer, AiApprovalAsk, AiQuestionAsk } from "@agent-harness/core/Authoring";
import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import { aiCallError } from "@agent-harness/core/Authoring";
import { AiToolSchema } from "@agent-harness/core/Authoring";
import { AiNotAnswerable, askToolApproval, attributed, autoApproved } from "../tools/Approval";
import {
  APPROVAL_NOT_APPROVED,
  AiApprovalVerdictKind,
  approvalDenialOf,
  approvalVerdictOfHeld,
} from "../tools/ApprovalVerdict";
import { AiErrorCode } from "@agent-harness/core/Authoring";
import { CATALOG_TOOLS } from "@agent-harness/core/Authoring";
import { assertNever } from "@agent-harness/protocol/Never";
import { ASK_USER_QUESTION, AiAskInputInvalid, answerResult, askUserQuestion, expiredQuestionResult } from "../tools/Ask";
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

export const SHELL_BUILTINS: Readonly<Record<string, string>> = { Bash: "command", bash: "command" };

export interface IAiToolNaming {
  cliTool(tool: string): string;
  plain(tool: string): string;
}

export interface IAiCallsKnown {
  flushFor(toolUseId: string): AiHarnessSignal[] | null;
}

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
  readonly duration: AiApprovalDuration | null;
  readonly automatic: boolean;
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

export type AiHostItem =
  | AiHostAsked
  | AiHostDecided
  | AiHostQuestionAsked
  | AiHostQuestionAnswered
  | AiHostQuestionExpired
  | AiHostQuestionBroke;

function monotonicSeconds(): number {
  return performance.now() / 1000;
}

export class AiHost {
  readonly builtins: readonly string[];

  readonly screened: ReadonlySet<string>;

  readonly canAsk: boolean;

  private readonly effectiveMode: AiPermissionMode;

  private readonly bypass: boolean;

  readonly canDecide: boolean;

  readonly ruled: Set<string>;

  readonly preallowed: ReadonlySet<string>;

  protected readonly offeredTools: Map<string, AiToolSpec>;

  protected readonly specs: Map<string, AiToolSpec>;

  protected readonly asks: Set<string>;

  readonly inbox = new AsyncQueue<unknown>({ name: "harness_inbox" });

  private holds = 0;

  private holdSince = 0;

  private heldSeconds = 0;

  private readonly approvals = new Map<string, readonly [AiApprovalDuration, string]>();

  protected readonly commandRules: readonly string[];

  private readonly questions: boolean;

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
    this.builtins = step.toolset.progressive === true ? [] : [...builtins];
    this.commandRules = step.permissions?.denyCommands ?? [];
    this.screened =
      this.commandRules.length > 0 ? new Set(this.builtins.filter((t) => t in SHELL_BUILTINS)) : new Set<string>();
    this.canAsk = step.approver !== null;
    this.canDecide = this.canAsk || step.autoApprove !== null || this.screened.size > 0;
    const ours = new Map([...step.toolset.specs].filter(([, spec]) => spec.location !== "client"));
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
    this.asks = new Set(
      [...this.specs]
        .filter(
          ([name, spec]) =>
            (aiToolSpecNeedsApproval(spec) && !bypass) || (!autonomous && this.ruled.has(name)),
        )
        .map(([name]) => name),
    );
  }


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

  starts(name: string): boolean {
    return !this.asks.has(name) && name !== ASK_USER_QUESTION;
  }


  stash(item: AiHostItem): void {
    const id = callId(item);
    const list = this.waiting.get(id);
    if (list === undefined) {
      this.waiting.set(id, [item]);
    } else {
      list.push(item);
    }
  }

  release(calls: IAiCallsKnown): [AiHarnessSignal[], boolean] {
    const out: AiHarnessSignal[] = [];
    for (const toolUseId of [...this.waiting.keys()]) {
      const made = calls.flushFor(toolUseId);
      if (made === null) {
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


  async call(tool: string, args: Record<string, unknown>, toolUseId: string | null): Promise<AiToolCompleted | AiToolFailed> {
    if (tool === CATALOG_TOOLS.CallLoadedTool && this.step.toolset.progressive === true) {
      const { name, input } = args;
      const catalog = typeof name === "string" ? this.step.toolset.catalog.get(name) : undefined;
      if (typeof name !== "string" || catalog === undefined || !this.step.toolset.enabled.names.has(name)
        || typeof input !== "object" || input === null || Array.isArray(input)) {
        return aiToolFailed(aiToolError(AiToolErrorKind.Denied, "tool_not_loaded", "Load the named tool before calling it with an input object.", false));
      }
      const spec = catalog.spec;
      const policy = verdictFor(spec, this.step.permissions ?? {}, { autoApprove: this.step.autoApprove, caller: this.step.caller }).verdict;
      if (policy === "deny") return notApproved("This tool is denied by the session.");
      const callId = toolUseId ?? this.step.ids();
      if (policy !== "allow") {
        if (askedByRule(spec, this.step.permissions)) this.ruled.add(name);
        const verdict = await this.approve({ toolName: this.naming.cliTool(name), input: input as Record<string, unknown>, toolUseId: callId });
        if (!verdict.allow) return notApproved(verdict.message ?? "not approved");
      }
      return await invoke(this.step, name, input as Record<string, unknown>, callId, this.conversationId);
    }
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

  private async unapproved(tool: string, args: Record<string, unknown>, toolUseId: string | null): Promise<AiToolFailed | null> {
    if (toolUseId !== null) {
      const known = this.approved.get(toolUseId);
      if (known !== undefined && known[0] === tool && known[1] === canonical(args)) {
        return null;
      }
    }
    if (toolUseId === null) {
      return notApproved("the CLI did not say which call this is, so it cannot be approved");
    }
    const verdict = await this.approve({ toolName: this.naming.cliTool(tool), input: args, toolUseId });
    return verdict.allow ? null : notApproved(verdict.message ?? "not approved");
  }

  held(): number {
    return this.heldSeconds + (this.holds > 0 ? monotonicSeconds() - this.holdSince : 0);
  }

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

  async question(args: Record<string, unknown>, toolUseId: string | null): Promise<AiToolCompleted | AiToolFailed> {
    return await this.holding(async () => {
      const step = this.step;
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
          return aiToolFailed(error.error);
        }
        throw error;
      }
      if (!toolUseId) {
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
        return aiToolCompleted(expiredQuestionResult(ask, held.seconds));
      }
      if (held instanceof AiHoldBroke) {
        const ends = failedEnd(AiErrorCode.AskFailed, `${ASK_USER_QUESTION}: the question hold failed: ${describeError(held.error)}`);
        this.inbox.put({ kind: "question_broke", toolUseId, ends } satisfies AiHostQuestionBroke);
        return aiToolFailed(aiToolError(AiToolErrorKind.Target, "ask_failed", "the form failed", false));
      }
      return aiToolFailed(aiToolError(AiToolErrorKind.Denied, "canceled", "the turn was canceled", false));
    });
  }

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

  async approve(request: AiToolApprovalRequest): Promise<AiToolApprovalVerdict> {
    return await this.holding(async () => {
      const step = this.step;
      const plain = this.naming.plain(request.toolName);
      if (this.step.toolset.progressive === true && !this.step.toolset.specs.has(plain) && !this.specs.has(plain)) {
        return { allow: false, message: "Use a tool exposed by the Agha catalog." };
      }
      const spec = this.step.toolset.specs.get(plain) ?? this.specs.get(plain) ?? builtinSpec(plain);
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
        const why = `${plain} runs: no command rule names it`;
        this.inbox.put(decidedItem(request, ask, true, "policy:command_rules", why, { automatic: true }));
        remember();
        return { allow: true, message: why };
      }
      const allowed = this.allowed(spec, plain);
      if (allowed !== null) {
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
        case AiApprovalVerdictKind.TimedOut: {
          const { by, reason: why } = approvalDenialOf(verdict);
          decided = decidedItem(request, ask, false, by, why);
          break;
        }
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
        out.push(aiToolStarted(item.request.toolUseId));
      }
      return out;
    }
    default:
      return assertNever(item, "host item");
  }
}

async function invoke(
  step: IAiHarnessServices,
  tool: string,
  args: Record<string, unknown>,
  toolUseId: string | null = null,
  conversationId: string | null = null,
): Promise<AiToolCompleted | AiToolFailed> {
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
    ...(step.assignments ? { assignments: step.assignments } : {}),
    ...(step.delegates ? { delegates: step.delegates } : {}),
    ...(step.permissions ? { permissions: step.permissions } : {}),
  });
  return await invokeSafely(step.tools, invocation);
}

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

function askedByRule(spec: AiToolSpec, permissions: AiPermissionSettings | null): boolean {
  const verdict = verdictFor(spec, permissions);
  return verdict.verdict === "ask" && verdict.by.startsWith("rule:");
}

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

export function failedEnd(code: string, message: string): AiHarnessEnd {
  const error = aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
  return aiHarnessEnd(AiTurnOutcome.Failed, {
    error,
    cause: safeCause(() => causeOfError(error, { source: "harness.host" }), { where: "harness.host" }),
  });
}
