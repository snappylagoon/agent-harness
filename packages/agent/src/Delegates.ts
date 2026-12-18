/**
 * Sub-agents: an agent that another agent can call, as a tool.
 *
 *     const researcher = new AiAgent("researcher", { model, tools: builtinTools(root) });
 *     const lead = new AiAgent("lead", {
 *       model,
 *       delegates: [{ name: "researcher", description: "Finds facts in the working folder.", agent: researcher }],
 *     });
 *
 * The lead sees one tool per delegate, `researcher(task)`, and calls it like any tool. It runs the delegate on that task and
 * the delegate's final answer comes back as the tool's result. Because it is a tool, it works on every harness: our own
 * loop calls it directly, and a coding CLI (Claude Code, Pi) reaches it through the tool endpoint like the rest of our tools.
 *
 * What the delegation does, and does not do:
 *
 * - **A delegate knows only its task.** It starts with no history: what the lead wants done goes in `task`, with
 *   everything it needs. Its answer is the whole result.
 * - **Approvals are the lead's person's.** A delegate that writes asks the person the lead asks, through the lead's
 *   approver, for that request (never by approving itself). A refusal ends the delegate's turn, and the lead's tool call
 *   fails as `denied`. A lead with nobody to ask gives its delegates nobody: a tool that writes is not offered to them.
 * - **A delegate has a budget of its own when one is set**: `maxSteps` and `maxSeconds` (no limit unless given, like every limit). When it is spent the
 *   call fails (`subagent_exhausted`, with whatever it had said) and the lead goes on. The delegate's tokens and cost are
 *   NOT added to the lead's budget: they are reported to `onFinish` (the response has them). The lead's own time budget is
 *   judged between its steps, so a lead can overrun its `maxSeconds` by at most a delegate's.
 * - **Stopping the lead stops its delegates.** A cancel of the lead's turn (or a coding CLI's) aborts the call's signal, and
 *   the delegate's run is cancelled with it, so it does not finish, and above all does not write, for a turn that was given
 *   up. A write it was already asked to approve is answered as stopped. What it did before the stop stays done.
 * - **Depth is fixed when the agents are built**: an agent that has delegates is `1 + the deepest of theirs` deep, and
 *   building one deeper than `MAX_DELEGATION_DEPTH` is refused. Nothing can call back up (a delegate is built before the agent
 *   that calls it), so there is no recursion to guard against at run time, on any harness.
 * - **A delegate's events are not in the lead's stream.** `onEvent` gets them, with the delegate and the call they belong
 *   to; the lead's stream has the tool call and its result, as for any tool.
 *
 * The call itself is a read: delegating is no action, and what the delegate does asks for itself. `access` may be
 * stricter, so a person approves each delegation.
 */

import type { AiAgent } from "./Agent";
import type { AiAgentEvent } from "./events/Kinds";
import { assertNever } from "@agent-harness/core";
import { AiTurnOutcome } from "./records/Outcome";
import type { AiAgentResponse } from "./Response";
import { aiAgentResponseOutputText } from "./Response";
import type { AiCaller } from "@agent-harness/core/Caller";
import type { AiApprover } from "./tools/Approval";
import {
  AiToolAccess,
  AiToolErrorKind,
  AiToolSpecSchema,
  AiToolProvenanceSchema,
  aiToolCompleted,
  aiToolError,
  aiToolFailed,
  aiToolFailedWith,
  approvalFor,
} from "./tools/Contract";
import type { AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec, IAiToolRuntime } from "./tools/Contract";
import { DELEGATE_BUDGET_MARK, jobHandleText } from "./tools/Jobs";
import { aiPermissionSettingsInherited } from "./tools/Permissions";
import { MAX_PENDING_DELEGATES } from "./Slots";
import type { IAiJobHost } from "./tools/Jobs";

/** How many agents may be stacked: a lead, its delegate, that delegate's delegate. */
export const MAX_DELEGATION_DEPTH = 3;

/** The tool failure code of a background delegate call refused because the chat already runs its cap. */
export const DELEGATE_CAP_REACHED_CODE = "delegate_cap_reached";
/** Seconds past a delegate's own time budget before its run is cancelled outright. */
const CANCEL_GRACE_SECONDS = 10;

/** What a delegate reports when it ends, for the host's accounting: the response has its status, tokens and cost. */
export type AiDelegateFinish = {
  readonly delegate: string;
  readonly callId: string;
  readonly response: AiAgentResponse;
  /** The session it ran in, when the lead's host gave it one. */
  readonly childSessionId?: string | null;
};

export type AiDelegate = {
  /** The tool name the lead calls it by: letters, digits, `_` and `-`. */
  readonly name: string;
  /** What the lead's model is told it does: when to call it, and what to put in `task`. */
  readonly description: string;
  readonly agent: AiAgent;
  /**
   * The id of a catalog agent (docs/AGENTS.md) this delegate runs as: a session host binds the child session to it with role
   * `delegate`. Left out, the delegate is the plain `agent` and no binding is written.
   */
  readonly agentId?: string;
  /** The call's own access. Default `read`: what the delegate does asks for itself. */
  readonly access?: AiToolAccess;
  readonly maxSteps?: number;
  readonly maxSeconds?: number;
  /** Told to the delegate for this task, beside the agent's own instructions. */
  readonly instructions?: string;
  /**
   * Run it as a job (`Jobs.ts`) when the call has a job host: the call returns the job's handle at once and the delegate's
   * answer is delivered when it ends. The lead being stopped does not stop it; cancelling the job does. Without a job host
   * it runs as any delegate does.
   */
  readonly background?: boolean;
  /**
   * With `background`: the most delegates that run at once for the lead's chat. With a session host the extra ones wait (the child's turn is
   * `pending`) and start as places free up, up to `MAX_PENDING_DELEGATES` more; a call past that is refused before any child
   * session is made. Without one, a call past the cap is refused. Left out, no cap.
   */
  readonly maxRunning?: number;
  /**
   * `required`: the delegate's tool takes the `issue` (a number) beside `task`, and a call without a valid one fails.
   * `optional`: the tool takes an optional `issue`; a call without one runs and leaves no task, a given one must be a positive integer.
   * A project chat's catalog delegates are `optional` (the bundled plugin `issue-gate` refuses a given number that is unknown or closed,
   * `plugin:issue-gate:issue_before_delegation`). Left out, the tool takes the `task` only.
   */
  readonly issue?: "required" | "optional";
  /**
   * `optional`: the delegate's tool takes an optional `task_folder` (a name): the runner makes that task folder and the sub-agent works
   * in it. Left out, the tool has no `task_folder` and the sub-agent works in the lead's folder.
   */
  readonly taskFolder?: "optional";
  /**
   * Given, the delegate's tool takes an optional `model` (a `<provider>:<offering>` address of the catalogue) and this says why an address cannot be used
   * (null when it can): a refused model is a tool error the lead reads and retries. Left out, the tool has no `model`.
   */
  readonly validateModel?: (address: string) => Promise<string | null>;
  readonly onEvent?: (event: AiAgentEvent, call: { readonly delegate: string; readonly callId: string }) => void;
  readonly onFinish?: (finish: AiDelegateFinish) => void;
};

/** A delegate that was refused before it began (a task folder that could not be made): the tool fails with `code`, and nothing of the sub-agent exists. */
export class AiDelegateRefused extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AiDelegateRefused";
    this.code = code;
  }
}

/** What a delegate's run ends with, and the session it ran in when a host gave it one (docs/JOBS_AND_SUBAGENT_SESSIONS.md). */
export type AiDelegateRun = {
  readonly response: AiAgentResponse;
  readonly childSessionId: string | null;
};

/**
 * Where a delegate's task runs, when the lead's host wants more than an in-memory run: the session layer's runner makes a
 * child session for it. Given per request (`AiRequestOptions.delegateRunner`), carried to the tool as
 * `AiToolInvocation.delegates`. With none, the delegate runtime runs `delegate.agent` itself, as before.
 */
export interface IAiDelegateRunner {
  /**
   * Make the sub-agent's session (when there is one) and run the task in it. `approver` is the lead's person's, lent for this
   * run; `signal` fires when the lead is stopped; the budget is the delegate's own.
   */
  run(input: {
    readonly delegate: AiDelegate;
    readonly task: string;
    readonly callId: string;
    readonly caller: AiCaller | null;
    readonly approver: AiApprover | null;
    readonly signal: AbortSignal | undefined;
    readonly instructions: string | undefined;
    /** The number of the issue the lead gave this delegate (a delegate with `issue` set, when the call gave one); the runner assigns it and moves it. */
    readonly issue?: number;
    /** The name of a new task folder the sub-agent works in (a delegate with `taskFolder: optional`); the runner makes it before the child exists and throws `AiDelegateRefused` when it cannot. */
    readonly taskFolder?: string;
    /** The model the lead chose for this delegate (already validated); absent: the child runs on the lead's own model. */
    readonly model?: string;
    readonly budget: { readonly maxSteps?: number; readonly maxSeconds?: number };
    /** Called with the child's session id as soon as it exists, before the run ends (a background job records it). */
    readonly onSession?: (childSessionId: string) => void;
  }): Promise<AiDelegateRun>;
}

/** What a delegate runtime needs of the agent that owns it: who answers its delegates' asks, now. */
export type AiDelegateHost = { approver(): AiApprover | null };

const TASK_PROPERTY = {
  type: "string",
  description: "What to do, with everything needed to do it: the sub-agent sees nothing of this conversation.",
} as const;

const ISSUE_PROPERTY = {
  type: "integer",
  minimum: 1,
  description: "The number of the issue this work is for (create it first with issue_write, op create): the sub-agent is given it and the issue follows its work.",
} as const;

const TASK_FOLDER_PROPERTY = {
  type: "string",
  description: "Optional: the name of a new task folder for this sub-agent to work in. Leave it out and the sub-agent works in your folder.",
} as const;

const MODEL_PROPERTY = {
  type: "string",
  description:
    "Optional: the model this sub-agent runs on, as <provider>:<offering> of the model catalogue. Leave it out and the sub-agent runs on the model you run on; give it only to pick another model for this one sub-agent.",
} as const;

/** The input schema of a delegate's tool: `task`, `issue` when the delegate requires one, and an optional `model` when the delegate can check one. */
export function delegateSchemaOf(delegate: Pick<AiDelegate, "issue" | "validateModel" | "taskFolder">): {
  readonly type: "object";
  readonly properties: Record<string, unknown>;
  readonly required: readonly string[];
  readonly additionalProperties: false;
} {
  const issue = delegate.issue !== undefined;
  return {
    type: "object",
    properties: { task: TASK_PROPERTY, ...(issue ? { issue: ISSUE_PROPERTY } : {}), ...(delegate.taskFolder === undefined ? {} : { task_folder: TASK_FOLDER_PROPERTY }), ...(delegate.validateModel === undefined ? {} : { model: MODEL_PROPERTY }) },
    required: delegate.issue === "required" ? ["task", "issue"] : ["task"],
    additionalProperties: false,
  };
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** How deep an agent with these delegates is: `1 + the deepest delegate`; none is `0`. */
export function delegationDepthOf(delegates: readonly AiDelegate[]): number {
  return delegates.length === 0 ? 0 : 1 + Math.max(...delegates.map((delegate) => delegate.agent.delegationDepth));
}

/** Refuse delegates that cannot work: a name the model cannot call, a name taken twice, or a stack too deep. */
export function checkDelegates(owner: string, delegates: readonly AiDelegate[]): void {
  const seen = new Set<string>();
  for (const delegate of delegates) {
    if (!NAME.test(delegate.name)) {
      throw new Error(`delegate '${delegate.name}' of ${owner}: a name is 1 to 64 letters, digits, '_' or '-'`);
    }
    if (seen.has(delegate.name)) {
      throw new Error(`${owner} has two delegates called '${delegate.name}'`);
    }
    seen.add(delegate.name);
    if (delegate.description.trim() === "") {
      throw new Error(`delegate '${delegate.name}' of ${owner} needs a description: the lead's model decides when to call it from that`);
    }
  }
  const depth = delegationDepthOf(delegates);
  if (depth > MAX_DELEGATION_DEPTH) {
    throw new Error(`${owner} would be ${depth} agents deep: at most ${MAX_DELEGATION_DEPTH}`);
  }
}

/** The tools an agent's delegates are, as a runtime: one tool per delegate, `task` in, the delegate's answer out. */
export class AiDelegateRuntime implements IAiToolRuntime {
  readonly name = "agents";

  private readonly byName = new Map<string, AiDelegate>();

  constructor(
    private readonly host: AiDelegateHost,
    delegates: readonly AiDelegate[],
  ) {
    for (const delegate of delegates) {
      this.byName.set(delegate.name, delegate);
    }
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    return [...this.byName.values()]
      .filter((delegate) => enabled.every || enabled.names.has(delegate.name))
      .map((delegate) => {
        const access = delegate.access ?? AiToolAccess.Read;
        const seconds = delegate.maxSeconds;
        return AiToolSpecSchema.parse({
          tool: { name: delegate.name, description: delegate.description, inputSchema: delegateSchemaOf(delegate) },
          access,
          approval: approvalFor(access, null),
          // the delegate's own time budget ends it first: this only has to be longer
          ...(seconds === undefined ? {} : { timeoutSeconds: seconds + CANCEL_GRACE_SECONDS + 5 }),
        });
      });
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const delegate = this.byName.get(call.tool);
    if (delegate === undefined || !call.enabled.names.has(call.tool)) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "not_enabled", `'${call.tool}' is not a sub-agent of this agent`);
    }
    const task = call.input["task"];
    if (typeof task !== "string" || task.trim() === "") {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", "task: give the sub-agent a task, as text");
    }
    const givenIssue = call.input["issue"];
    if ((delegate.issue === "required" || (delegate.issue === "optional" && givenIssue !== undefined && givenIssue !== null)) && issueNumberOf(givenIssue) === null) {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", "issue: give the number of the issue this work is for (create it first with issue_write, op create)");
    }
    const folder = call.input["task_folder"];
    if (folder !== undefined && (typeof folder !== "string" || folder.trim() === "" || delegate.taskFolder === undefined)) {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", "task_folder: give the name of a new task folder, or leave it out");
    }
    const model = call.input["model"];
    if (model !== undefined && (typeof model !== "string" || model.trim() === "" || delegate.validateModel === undefined)) {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", "model: give a <provider>:<offering> address of the model catalogue, or leave it out");
    }
    if (typeof model === "string" && delegate.validateModel !== undefined) {
      const refused = await delegate.validateModel(model);
      if (refused !== null) {
        return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", `model: ${refused}. Pick another model of the catalogue, or leave model out to use your own.`);
      }
    }
    if (call.signal?.aborted === true) {
      // the lead was stopped before this call began: nothing of the sub-agent's starts
      return aiToolFailedWith(AiToolErrorKind.Denied, "subagent_canceled", `${delegate.name} was not started: the lead was stopped`);
    }
    const jobs = delegate.background === true ? call.jobs : undefined;
    if (jobs !== undefined) {
      return await this.startJob(delegate, task, call, jobs);
    }
    // the lead being stopped stops the sub-agent: it must not go on, and above all not write, for a turn that was given up
    try {
      return this.finish(delegate, call, await this.execute(delegate, task, call, call.signal));
    } catch (error) {
      if (error instanceof AiDelegateRefused) {
        return aiToolFailedWith(AiToolErrorKind.Target, error.code, `${delegate.name} was not started: ${error.message}`);
      }
      throw error;
    }
  }

  /** Tell `onFinish`, and give the lead the run's end as the tool's outcome. */
  private finish(delegate: AiDelegate, call: AiToolInvocation, ran: AiDelegateRun): AiToolOutcome {
    delegate.onFinish?.({ delegate: delegate.name, callId: call.callId, response: ran.response, childSessionId: ran.childSessionId });
    return delegateOutcomeOf(delegate.name, ran.response, ran.childSessionId);
  }

  /**
   * A `background` delegate: its run is a job of the host the loop gave the call, so the call returns the handle at once.
   * The lead's stop signal does not reach the run (the job outlives the turn); cancelling the job does. The run begins
   * first, so the job knows its child session: the handle is given once the session exists.
   */
  private async startJob(delegate: AiDelegate, task: string, call: AiToolInvocation, jobs: IAiJobHost): Promise<AiToolOutcome> {
    if (delegate.maxRunning !== undefined) {
      // a session run queues the extra delegates (their turns wait `pending` for a place: Slots.ts) up to a bound; an in-memory run has no queue
      const refuseAt = delegate.maxRunning + (call.delegates === undefined ? 0 : MAX_PENDING_DELEGATES);
      const running = await jobs.running({ subAgents: true });
      if (running >= refuseAt) {
        return aiToolFailedWith(
          AiToolErrorKind.Denied,
          DELEGATE_CAP_REACHED_CODE,
          `${delegate.name} was not started: ${running} delegates are already running or waiting in this chat. Wait for a result, or queue the issue instead.`,
        );
      }
    }
    const controller = new AbortController();
    let sessionKnown: (childSessionId: string | null) => void = () => undefined;
    const known = new Promise<string | null>((resolve) => {
      sessionKnown = resolve;
    });
    if (call.delegates === undefined) {
      // an in-memory run has no session to wait for
      sessionKnown(null);
    }
    const running = this.execute(delegate, task, call, controller.signal, (childSessionId) => sessionKnown(childSessionId));
    // a run that ends (or throws) before it names a session has none to name
    let refused: AiDelegateRefused | null = null;
    const ended = running.then(
      () => sessionKnown(null),
      (error: unknown) => {
        // a refusal before the session: no job is started (the run's rejection is handled here)
        refused = error instanceof AiDelegateRefused ? error : null;
        sessionKnown(null);
      },
    );
    const childSessionId = await known;
    const refusal = refused as AiDelegateRefused | null;
    if (refusal !== null) {
      return aiToolFailedWith(AiToolErrorKind.Target, refusal.code, `${delegate.name} was not started: ${refusal.message}`);
    }
    const record = await jobs.start({
      tool: delegate.name,
      callId: call.callId,
      caller: call.caller,
      childSessionId,
      run: async (signal) => {
        const stop = (): void => controller.abort();
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) {
          stop();
        }
        try {
          const outcome = this.finish(delegate, call, await running);
          if (outcome.kind === "completed") {
            return outcome.output;
          }
          // the same words the foreground call fails with
          throw new Error(outcome.kind === "failed" ? outcome.error.message : `${delegate.name} did not finish`);
        } finally {
          signal.removeEventListener("abort", stop);
          await ended;
        }
      },
    });
    return aiToolCompleted(jobHandleText(record));
  }

  /**
   * Run the delegate on the task: through the lead's runner when the call carries one (a child session), else the agent
   * itself. `signal` is what stops it: the lead's for a foreground call, the job's for a background one.
   */
  private async execute(
    delegate: AiDelegate,
    task: string,
    call: AiToolInvocation,
    signal: AbortSignal | undefined,
    onSession?: (childSessionId: string) => void,
  ): Promise<AiDelegateRun> {
    const seconds = delegate.maxSeconds;
    const maxSteps = delegate.maxSteps;
    // only the limits the delegate names: the rest is what the child's settings say (no limit by default)
    const budget = { ...(maxSteps === undefined ? {} : { maxSteps }), ...(seconds === undefined ? {} : { maxSeconds: seconds }) };
    const info = { delegate: delegate.name, callId: call.callId };
    const issue = delegate.issue !== undefined ? issueNumberOf(call.input["issue"]) : null;
    const folder = typeof call.input["task_folder"] === "string" ? call.input["task_folder"].trim() : null;
    const chosen = typeof call.input["model"] === "string" ? call.input["model"] : null;
    if (call.delegates !== undefined) {
      const controller = new AbortController();
      // the budget ends the run first; this is for a run stuck where no budget is judged
      const timer = seconds === undefined ? undefined : setTimeout(() => controller.abort(), (seconds + CANCEL_GRACE_SECONDS) * 1000);
      const stop = (): void => controller.abort();
      signal?.addEventListener("abort", stop, { once: true });
      if (signal?.aborted === true) {
        stop();
      }
      try {
        return await call.delegates.run({
          delegate,
          task,
          callId: call.callId,
          caller: call.caller,
          approver: this.host.approver(),
          signal: controller.signal,
          instructions: delegate.instructions,
          ...(issue === null ? {} : { issue }),
          ...(folder === null ? {} : { taskFolder: folder }),
          ...(chosen === null ? {} : { model: chosen }),
          budget,
          ...(onSession !== undefined ? { onSession } : {}),
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
      }
    }
    const child = call.permissions === undefined
      ? delegate.agent
      : delegate.agent.withPermissions(aiPermissionSettingsInherited(call.permissions, delegate.agent.settings.permissions));
    const run = child.request(task, {
      caller: call.caller,
      approver: this.host.approver(),
      ...(delegate.instructions !== undefined ? { instructions: delegate.instructions } : {}),
      metadata: { delegate: delegate.name, delegated_by_call: call.callId },
      settings: { budget },
    });
    if (delegate.onEvent !== undefined) {
      const forward = delegate.onEvent;
      run.onEvent((event) => forward(event, info));
    }
    // the budget ends the run first; this is for a run stuck where no budget is judged (a model call that never returns)
    const timer = seconds === undefined ? undefined : setTimeout(() => run.cancel("the sub-agent ran past its time"), (seconds + CANCEL_GRACE_SECONDS) * 1000);
    const stop = (): void => void run.cancel("the lead was stopped");
    signal?.addEventListener("abort", stop, { once: true });
    // it may have fired between the check and the listener
    if ((signal as AbortSignal | undefined)?.aborted === true) {
      stop();
    }
    try {
      return { response: await run, childSessionId: null };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }
}

/** An issue number: a positive integer; anything else is null. */
export function issueNumberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

/** The marker a result ends with when the delegate ran in a session of its own. */
function sessionMarker(childSessionId: string | null): string {
  return childSessionId === null ? "" : ` (sub-agent session ${childSessionId})`;
}

/** What a delegate's response is to the lead: its answer, or a failed call that says why and keeps what it had said. */
export function delegateOutcomeOf(name: string, response: AiAgentResponse, childSessionId: string | null = null): AiToolOutcome {
  const said = aiAgentResponseOutputText(response).trim();
  const marker = sessionMarker(childSessionId);
  const provenance = childSessionId === null ? null : AiToolProvenanceSchema.parse({ childSessionId });
  const failed = (kind: AiToolErrorKind, code: string, message: string): AiToolOutcome =>
    aiToolFailed(aiToolError(kind, code, `${message}${marker}`, false), provenance);
  switch (response.status) {
    case AiTurnOutcome.Completed:
      return aiToolCompleted(`${said === "" ? `(${name} gave no answer)` : said}${marker}`, provenance);
    case AiTurnOutcome.Canceled:
      return failed(
        AiToolErrorKind.Denied,
        "subagent_canceled",
        `${name} was stopped${response.reason ? `: ${response.reason}` : ""}. Nothing it was refused was done.`,
      );
    case AiTurnOutcome.Exhausted:
      return failed(
        AiToolErrorKind.Timeout,
        "subagent_exhausted",
        `${name} ${DELEGATE_BUDGET_MARK} ${response.exhaustedBy} before it finished${said === "" ? "" : `. It had said: ${said}`}`,
      );
    case AiTurnOutcome.Suspended:
      return failed(AiToolErrorKind.Target, "subagent_suspended", `${name} stopped to wait for a person, which a sub-agent cannot do`);
    case AiTurnOutcome.Failed:
      return failed(
        AiToolErrorKind.Target,
        "subagent_failed",
        `${name} failed${response.reason ? `: ${response.reason}` : ""}${said === "" ? "" : `. It had said: ${said}`}`,
      );
    default:
      return assertNever(response, "turn outcome");
  }
}
