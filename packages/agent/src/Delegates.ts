
import { softTimeLimitReached } from "./engine/Budget";
import type { AiAgent } from "./Agent";
import type { AiAgentEvent } from "./events/Kinds";
import { AGENT_LIST, AGENT_START, AGENT_START_MAX, HARNESS_IDS, HARNESS_NAME, AiErrorCode, assertNever, isAiCallError, type AiReasoningEffort } from "@agent-harness/core";
import { adaptReasoningEffort, AI_REASONING_EFFORTS, aiReasoningEffortOf, LOCAL_REASONING_CHOICES } from "@agent-harness/core/ModelSelection";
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

export const MAX_DELEGATION_DEPTH = 3;

export const DELEGATE_CAP_REACHED_CODE = "delegate_cap_reached";
export const DELEGATE_TREE_FULL_CODE = "delegate_tree_full";

export type AiDelegateFinish = {
  readonly delegate: string;
  readonly callId: string;
  readonly response: AiAgentResponse;
  readonly childSessionId?: string | null;
};

export type AiDelegate = {
  readonly name: string;
  readonly description: string;
  readonly agent: AiAgent;
  readonly agentId?: string;
  /** Offered through agent_list and agent_start instead of as a tool of its own. */
  readonly grouped?: boolean;
  readonly access?: AiToolAccess;
  readonly maxSteps?: number;
  readonly maxSeconds?: number;
  readonly instructions?: string;
  readonly background?: boolean;
  readonly maxRunning?: number;
  readonly issue?: "required" | "optional";
  readonly taskFolder?: "optional";
  readonly selection?: {
    readonly harness: string;
    readonly validateNative: (harness: string, model: string, reasoning?: string) => Promise<string | null>;
  };
  readonly validateModel?: (address: string) => Promise<string | null>;
  readonly onEvent?: (event: AiAgentEvent, call: { readonly delegate: string; readonly callId: string }) => void;
  readonly onFinish?: (finish: AiDelegateFinish) => void;
};

export class AiDelegateRefused extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AiDelegateRefused";
    this.code = code;
  }
}

export type AiDelegateRun = {
  readonly response: AiAgentResponse;
  readonly childSessionId: string | null;
};

export interface IAiDelegateRunner {
  run(input: {
    readonly delegate: AiDelegate;
    readonly task: string;
    readonly name?: string;
    readonly callId: string;
    readonly caller: AiCaller | null;
    readonly approver: AiApprover | null;
    readonly signal: AbortSignal | undefined;
    readonly instructions: string | undefined;
    readonly issue?: number;
    readonly taskFolder?: string;
    readonly harness?: string;
    readonly model?: string;
    readonly reasoning?: AiReasoningEffort;
    readonly budget: { readonly maxSteps?: number; readonly maxSeconds?: number; readonly wrapUpSeconds?: number; readonly softSeconds?: boolean };
    readonly onSession?: (childSessionId: string) => void;
  }): Promise<AiDelegateRun>;
}

export type AiDelegateHost = { approver(): AiApprover | null };

const NAME_PROPERTY = { type: "string", minLength: 1, maxLength: 80, description: "Optional display name for this child." } as const;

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

const HARNESS_PROPERTY = {
  type: "string", enum: [HARNESS_NAME, ...HARNESS_IDS],
  description: "Defaults to the lead's harness. When switching, also supply a model from the selected harness.",
} as const;

const MODEL_PROPERTY = {
  type: "string",
  description: `Model listed by the selected harness. For ${HARNESS_NAME} use <provider>:<offering>. Omit to keep the lead's model on the same harness.`,
} as const;

const reasoningProperty = (native: boolean) => ({ type: "string", enum: native ? AI_REASONING_EFFORTS : LOCAL_REASONING_CHOICES } as const);

const TIMEOUT_SECONDS_PROPERTY = {
  type: "number",
  exclusiveMinimum: 0,
  description:
    "Optional: time limit in seconds for this sub-agent. Leave it out for no time limit. When reached, the sub-agent is steered to summarize and finish its work with tool calls disabled.",
} as const;

export function delegateSchemaOf(delegate: Pick<AiDelegate, "issue" | "validateModel" | "taskFolder" | "selection">): {
  readonly type: "object";
  readonly properties: Record<string, unknown>;
  readonly required: readonly string[];
  readonly additionalProperties: false;
} {
  const issue = delegate.issue !== undefined;
  return {
    type: "object",
    properties: {
      name: NAME_PROPERTY,
      task: TASK_PROPERTY,
      ...(issue ? { issue: ISSUE_PROPERTY } : {}),
      ...(delegate.taskFolder === undefined ? {} : { task_folder: TASK_FOLDER_PROPERTY }),
      ...(delegate.selection === undefined ? {} : { harness: HARNESS_PROPERTY }),
      ...(delegate.validateModel === undefined ? {} : { model: MODEL_PROPERTY }),
      reasoning: reasoningProperty(delegate.selection !== undefined),
      timeout_seconds: TIMEOUT_SECONDS_PROPERTY,
    },
    required: delegate.issue === "required" ? ["task", "issue"] : ["task"],
    additionalProperties: false,
  };
}

function startSchemaOf(delegates: readonly AiDelegate[]) {
  const has = (key: "issue" | "taskFolder" | "validateModel" | "selection"): boolean => delegates.some((delegate) => delegate[key] !== undefined);
  return {
    type: "object",
    properties: {
      agents: {
        type: "array",
        minItems: 1,
        maxItems: AGENT_START_MAX,
        description: "The sub-agents to start, one entry each. They run at the same time, in the background.",
        items: {
          type: "object",
          properties: {
            agent: { type: "string", enum: delegates.map((delegate) => delegate.agentId ?? delegate.name), description: `An agent id, as ${AGENT_LIST} gives it.` },
            name: NAME_PROPERTY,
            task: TASK_PROPERTY,
            ...(has("issue") ? { issue: ISSUE_PROPERTY } : {}),
            ...(has("taskFolder") ? { task_folder: TASK_FOLDER_PROPERTY } : {}),
            ...(has("selection") ? { harness: HARNESS_PROPERTY } : {}),
            ...(has("validateModel") ? { model: MODEL_PROPERTY } : {}),
            reasoning: reasoningProperty(has("selection")),
            timeout_seconds: TIMEOUT_SECONDS_PROPERTY,
          },
          required: ["agent", "task"],
          additionalProperties: false,
        },
      },
    },
    required: ["agents"],
    additionalProperties: false,
  };
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

export function delegationDepthOf(delegates: readonly AiDelegate[]): number {
  return delegates.length === 0 ? 0 : 1 + Math.max(...delegates.map((delegate) => delegate.agent.delegationDepth));
}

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
    const grouped = this.grouped();
    const listed = [...this.byName.values()]
      .filter((delegate) => delegate.grouped !== true && (enabled.every || enabled.names.has(delegate.name)))
      .map((delegate) => {
        const access = delegate.access ?? AiToolAccess.Read;
        return AiToolSpecSchema.parse({
          tool: { name: delegate.name, description: delegate.description, inputSchema: delegateSchemaOf(delegate) },
          access,
          approval: approvalFor(access, null),
        });
      });
    if (grouped.length === 0) return listed;
    const own = (name: string, description: string, inputSchema: Record<string, unknown>): AiToolSpec =>
      AiToolSpecSchema.parse({ tool: { name, description, inputSchema }, access: AiToolAccess.Read, approval: approvalFor(AiToolAccess.Read, null) });
    return [
      ...listed,
      own(AGENT_LIST, `List the agents you can start with ${AGENT_START}, with what each one is for.`, { type: "object", properties: {}, additionalProperties: false }),
      own(AGENT_START, "Start one or more sub-agents in the background. Each result arrives later in this conversation. A sub-agent cannot start sub-agents.", startSchemaOf(grouped)),
    ];
  }

  private grouped(): AiDelegate[] {
    return [...this.byName.values()].filter((delegate) => delegate.grouped === true);
  }

  private async startMany(call: AiToolInvocation): Promise<AiToolOutcome> {
    const entries = call.input["agents"];
    if (!Array.isArray(entries) || entries.length === 0 || entries.length > AGENT_START_MAX) {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", `agents: give 1 to ${AGENT_START_MAX} entries of {agent, task}`);
    }
    const byId = new Map(this.grouped().map((delegate) => [delegate.agentId ?? delegate.name, delegate]));
    const outcomes: AiToolOutcome[] = [];
    for (const [index, entry] of entries.entries()) {
      const { agent, ...input } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
      const delegate = typeof agent === "string" ? byId.get(agent) : undefined;
      // Each child needs a call id of its own: its session and its job are keyed by it.
      const callId = entries.length === 1 ? call.callId : `${call.callId}#${index}`;
      outcomes.push(delegate === undefined
        ? aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", `agent: '${String(agent)}' is not an agent you can start (see ${AGENT_LIST})`)
        : await this.startOne(delegate, { ...call, callId, input: input as AiToolInvocation["input"] }));
    }
    if (outcomes.length === 1) return outcomes[0]!;
    // One line for each entry, in order: the app pairs each line with its task.
    const text = outcomes
      .map((outcome) => (outcome.kind === "completed" ? String(outcome.output) : outcome.kind === "failed" ? outcome.error.message : "not started").replaceAll("\n", " "))
      .join("\n");
    return outcomes.some((outcome) => outcome.kind === "completed") ? aiToolCompleted(text) : aiToolFailedWith(AiToolErrorKind.Target, "not_started", text);
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const grouped = this.grouped();
    if (grouped.length > 0 && call.tool === AGENT_LIST) {
      return aiToolCompleted(grouped.map((delegate) => `- ${delegate.agentId ?? delegate.name}: ${delegate.description}`).join("\n"));
    }
    if (grouped.length > 0 && call.tool === AGENT_START) {
      return await this.startMany(call);
    }
    const delegate = this.byName.get(call.tool);
    if (delegate === undefined || delegate.grouped === true || !call.enabled.names.has(call.tool)) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "not_enabled", `'${call.tool}' is not a sub-agent of this agent`);
    }
    return await this.startOne(delegate, call);
  }

  private async startOne(delegate: AiDelegate, call: AiToolInvocation): Promise<AiToolOutcome> {
    const name = call.input["name"];
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > NAME_PROPERTY.maxLength || /[\r\n]/.test(name))) {
      return aiToolFailedWith(AiToolErrorKind.Input, AiErrorCode.InvalidInput, "name: give a single line of up to 80 characters");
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
    const requested = call.input["harness"];
    const selection = delegate.selection;
    if (requested !== undefined && (!selection || !call.delegates || !HARNESS_PROPERTY.enum.some(id => id === requested))) {
      return aiToolFailedWith(AiToolErrorKind.Input, AiErrorCode.InvalidInput, "harness: choose an available harness for this delegate");
    }
    const harness = typeof requested === "string" ? requested : selection?.harness;
    const model = call.input["model"];
    if (harness !== selection?.harness && model === undefined) {
      return aiToolFailedWith(AiToolErrorKind.Input, AiErrorCode.InvalidInput, "model: choose a model when changing harness");
    }
    if (model !== undefined && (typeof model !== "string" || model.trim() === "" || delegate.validateModel === undefined)) {
      return aiToolFailedWith(AiToolErrorKind.Input, AiErrorCode.InvalidInput, "model: give a model listed by the selected harness");
    }
    const reasoning = call.input["reasoning"];
    const choices = harness && harness !== HARNESS_NAME ? AI_REASONING_EFFORTS : LOCAL_REASONING_CHOICES;
    if (reasoning !== undefined && !choices.some((choice) => choice === reasoning)) {
      return aiToolFailedWith(AiToolErrorKind.Input, AiErrorCode.InvalidInput, `reasoning: give one of ${choices.join(", ")}, or leave it out`);
    }
    if (typeof model === "string" && delegate.validateModel !== undefined) {
      const refused = selection && harness && harness !== HARNESS_NAME
        ? await selection.validateNative(harness, model, typeof reasoning === "string" ? reasoning : undefined)
        : await delegate.validateModel(model);
      if (refused !== null) {
        return aiToolFailedWith(AiToolErrorKind.Input, AiErrorCode.InvalidInput, refused);
      }
    }
    const givenTimeout = call.input["timeout_seconds"];
    if (givenTimeout !== undefined && givenTimeout !== null && timeoutSecondsOf(givenTimeout) === null) {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", "timeout_seconds: give a positive number of seconds, or leave it out");
    }
    if (call.signal?.aborted === true) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "subagent_canceled", `${delegate.name} was not started: the lead was stopped`);
    }
    const jobs = delegate.background === true ? call.jobs : undefined;
    if (jobs !== undefined) {
      return await this.startJob(delegate, task, call, jobs);
    }
    try {
      return this.finish(delegate, call, await this.execute(delegate, task, call, call.signal));
    } catch (error) {
      if (error instanceof AiDelegateRefused) {
        return aiToolFailedWith(AiToolErrorKind.Target, error.code, `${delegate.name} was not started: ${error.message}`);
      }
      throw error;
    }
  }

  private finish(delegate: AiDelegate, call: AiToolInvocation, ran: AiDelegateRun): AiToolOutcome {
    delegate.onFinish?.({ delegate: delegate.name, callId: call.callId, response: ran.response, childSessionId: ran.childSessionId });
    return delegateOutcomeOf(delegate.name, ran.response, ran.childSessionId);
  }

  private async startJob(delegate: AiDelegate, task: string, call: AiToolInvocation, jobs: IAiJobHost): Promise<AiToolOutcome> {
    if (delegate.maxRunning !== undefined) {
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
      sessionKnown(null);
    }
    const running = this.execute(delegate, task, call, controller.signal, (childSessionId) => sessionKnown(childSessionId));
    let refused: AiDelegateRefused | null = null;
    const ended = running.then(
      () => sessionKnown(null),
      (error: unknown) => {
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
      // A sub-agent has no job deadline: its own time limit, if any, asks it to sum up.
      timeoutSeconds: null,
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
          throw new Error(outcome.kind === "failed" ? outcome.error.message : `${delegate.name} did not finish`);
        } finally {
          signal.removeEventListener("abort", stop);
          await ended;
        }
      },
    });
    return aiToolCompleted(jobHandleText(record));
  }

  private async execute(
    delegate: AiDelegate,
    task: string,
    call: AiToolInvocation,
    signal: AbortSignal | undefined,
    onSession?: (childSessionId: string) => void,
  ): Promise<AiDelegateRun> {
    const givenSeconds = timeoutSecondsOf(call.input["timeout_seconds"]);
    const seconds =
      givenSeconds === null
        ? delegate.maxSeconds
        : delegate.maxSeconds === undefined
          ? givenSeconds
          : Math.min(delegate.maxSeconds, givenSeconds);
    const maxSteps = delegate.maxSteps;
    const budget = { ...(maxSteps === undefined ? {} : { maxSteps }), ...(seconds === undefined ? {} : { maxSeconds: seconds, softSeconds: true }) };
    const info = { delegate: delegate.name, callId: call.callId };
    const issue = delegate.issue !== undefined ? issueNumberOf(call.input["issue"]) : null;
    const folder = typeof call.input["task_folder"] === "string" ? call.input["task_folder"].trim() : null;
    const chosen = typeof call.input["model"] === "string" ? call.input["model"] : null;
    const reasoning = aiReasoningEffortOf(call.input["reasoning"]);
    if (call.delegates !== undefined) {
      const controller = new AbortController();
      const stop = (): void => controller.abort();
      signal?.addEventListener("abort", stop, { once: true });
      if (signal?.aborted === true) {
        stop();
      }
      try {
        return await call.delegates.run({
          delegate,
          task,
          ...(typeof call.input["name"] === "string" ? { name: call.input["name"].trim() } : {}),
          callId: call.callId,
          caller: call.caller,
          approver: this.host.approver(),
          signal: controller.signal,
          instructions: delegate.instructions,
          ...(issue === null ? {} : { issue }),
          ...(folder === null ? {} : { taskFolder: folder }),
          ...(typeof call.input["harness"] === "string" ? { harness: call.input["harness"] } : {}),
          ...(chosen === null ? {} : { model: chosen }),
          ...(reasoning === undefined ? {} : { reasoning }),
          budget,
          ...(onSession !== undefined ? { onSession } : {}),
        });
      } finally {
        signal?.removeEventListener("abort", stop);
      }
    }
    const child = call.permissions === undefined
      ? delegate.agent
      : delegate.agent.withPermissions(aiPermissionSettingsInherited(call.permissions, delegate.agent.settings.permissions));
    if (reasoning !== undefined) {
      const target = chosen ?? child.defaults.model;
      const capabilities = await child.generator.capabilities(target);
      if (isAiCallError(capabilities)) {
        throw new AiDelegateRefused(capabilities.code, `reasoning: could not validate model '${target}': ${capabilities.message}`);
      }
      if (adaptReasoningEffort(reasoning, capabilities.input.reasoning) === undefined) {
        throw new AiDelegateRefused(AiErrorCode.UnsupportedSetting, `reasoning: model '${target}' does not support '${reasoning}'`);
      }
    }
    const text = {
      ...(chosen === null ? {} : { model: chosen }),
      ...(reasoning === undefined ? {} : { reasoning }),
    };
    const run = child.request(task, {
      caller: call.caller,
      approver: this.host.approver(),
      ...(delegate.instructions !== undefined ? { instructions: delegate.instructions } : {}),
      metadata: { delegate: delegate.name, delegated_by_call: call.callId },
      settings: { budget, ...(Object.keys(text).length === 0 ? {} : { generation: { text } }) },
    });
    if (delegate.onEvent !== undefined) {
      const forward = delegate.onEvent;
      run.onEvent((event) => forward(event, info));
    }
    const stop = (): void => void run.cancel("the lead was stopped");
    signal?.addEventListener("abort", stop, { once: true });
    if ((signal as AbortSignal | undefined)?.aborted === true) {
      stop();
    }
    try {
      return { response: await run, childSessionId: null };
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }
}

export function issueNumberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

export function timeoutSecondsOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function sessionMarker(childSessionId: string | null): string {
  return childSessionId === null ? "" : ` (sub-agent session ${childSessionId})`;
}

export function delegateOutcomeOf(name: string, response: AiAgentResponse, childSessionId: string | null = null): AiToolOutcome {
  const text = aiAgentResponseOutputText(response).trim();
  const cut = response.context !== null && softTimeLimitReached(response.context, response.endedAt);
  const said = cut && text !== "" ? `(stopped at its time limit; this is its summary)
${text}` : text;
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
