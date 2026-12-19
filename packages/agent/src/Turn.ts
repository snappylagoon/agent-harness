/**
 * The turn's frame: a request becomes its first context (`start`), and its last context its response (`end`). Neither is a
 * node: they open and close the turn the graph runs, rather than run inside it.
 *
 * `start` takes the agent's defaults and the request, resolves what the request overrides, and builds the context through
 * its constructor, so every rule of the values judges it. Any step that fails returns an `AiRefused` (an
 * `AiCallError(kind=request)` and the stage that raised it) and emits nothing, as a refused `AiCall` fires `error` without
 * `started`: no turn began, and the agent announces it as `request.refused`. Only once everything held does it emit
 * `request.received`, `turn.started` and the user message's `message.appended`.
 *
 * The tools are the agent's enabled list, by name (every tool the runtime serves when the agent names none), listed from
 * its runtime once: what the runtime serves is declared, and an enabled tool it does not serve is left out and named on
 * `context.built`.
 */

import { AiAnswerInvalid, checkAnswer } from "@agent-harness/core/ask/index";
import {
  type AiAnswer,
  type AiCaller,
  type AiCallError,
  isAiCallError,
  AiRole,
  SKILL_TURN_TOOLS,
  aiMessageFromText,
  type AiMessage,
} from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError, aiMessagesOpenToolUseIds } from "@agent-harness/core/generation/index";
import { aiMessageWithCaller, aiMessageWithId } from "@agent-harness/core/Messages";
import { askUserQuestionSpec } from "./tools/Ask";
import { AiToolCallState } from "./tools/Call";
import {
  AiToolNotListed,
  aiToolAccessRank,
  aiToolListEverything,
  aiToolListNarrowed,
  aiToolListOf,
} from "./tools/Contract";
import { aiPermissionSettingsAutonomous, aiPermissionSettingsNarrowed } from "./tools/Permissions";
import { resolveTools } from "./tools/Toolset";
import { aiMessageWithTurnNotes } from "./TurnNote";
import type { AiAgentIdentity } from "./AgentIdentity";
import { elapsedSeconds } from "./engine/Budget";
import { aiSteer } from "./engine/Steering";
import { aiGraphStepNow, emitEvent } from "./engine/Step";
import type { AiGraphStep } from "./engine/Step";
import {
  AiAgentCommandName,
  AiMessageAppendedEvent,
  AiMessageSource,
  AiRefusalStage,
  AiRequestReceivedEvent,
  AiTurnEndedEvent,
  AiTurnResumedEvent,
  AiTurnStartedEvent,
} from "./events/Kinds";
import { resolveWaitSettings } from "./records/AgentConfig";
import { callsOf } from "./records/Calls";
import { loadedIn, skillsLoadedIn } from "./records/Catalog";
import { safeCauseOfEnd } from "./records/Cause";
import type { AiTurnCause } from "./records/Cause";
import {
  AiAgentContextSchema,
  AiTurnContextSchema,
  AiTurnSpendSchema,
  aiAgentContextWithTurn,
  aiTurnContextStep,
  aiTurnSpendWithElapsed,
  aiTurnSpendWithHeld,
  named,
} from "./records/Context";
import type { AiAgentContext, AiBudgetDimension } from "./records/Context";
import { hiddenIds } from "./records/Messages";
import { AiTurnOutcome } from "./records/Outcome";
import { aiGraphRoutingLevel, AiGraphRouting } from "./records/Routing";
import { aiContextSettingsLifted } from "./records/Settings";
import { aiResolutionKind } from "./records/Suspension";
import type { AiExpired, AiResolution, AiSuspension } from "./records/Suspension";
import type { AiAgentDefaults, AiAgentRequest } from "./Request";
import { AiAgentResponseSchema } from "./Response";
import type { AiAgentResponse } from "./Response";
import type { IAiHarness } from "./harness/Port";

/**
 * The conversation a request names, and the one its history already belongs to (the context's, or the response it
 * continues): either may be `null`.
 */
export function conversationIds(request: AiAgentRequest): [string | null, string | null] {
  const context = request.context as { conversationId?: string | null } | null;
  let inherited = context?.conversationId ?? null;
  if (inherited === null && request.previous !== null) {
    inherited = request.previous.conversationId;
  }
  return [request.conversationId, inherited];
}

/** The conversation a turn is in: the one named, else the history's, else its own id: the first turn is the root. */
export function conversationOf(request: AiAgentRequest, turnId: string): string {
  const [given, inherited] = conversationIds(request);
  return given || inherited || turnId;
}

/** Why `start` refused a request, and at which of its checks. */
export type AiRefused = {
  readonly refused: true;
  readonly error: AiCallError;
  readonly stage: AiRefusalStage;
};

/** Whether `start` refused (`isinstance(started, AiRefused)`). */
export function isAiRefused(value: AiAgentContext | AiRefused): value is AiRefused {
  return "refused" in value && value.refused === true;
}

/** A suspended turn taken up again: the transcript it stopped with (its open calls open), where it stopped, and what arrived. */
export type AiResumption = {
  readonly suspension: AiSuspension;
  readonly messages: readonly AiMessage[];
  readonly resolutions: readonly AiResolution[];
};

function requestError(stage: AiRefusalStage, code: string, message: string): AiRefused {
  const error = aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
  return { refused: true, error, stage };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The turn's first context, or why the request is refused. A refusal emits nothing here: the agent announces it as
 * `request.refused`, since no turn exists to carry the usual events.
 *
 * With `resumed`, the context is the suspended turn's: the same arguments are resolved the same way, the history, the user
 * message and the turn's own messages come from the transcript it stopped with, the time it waited is added to what it held,
 * and the only event is `turn.resumed`.
 */
export async function start(options: {
  readonly defaults: AiAgentDefaults;
  readonly request: AiAgentRequest;
  readonly at: Date;
  readonly step: AiGraphStep;
  readonly resumed?: AiResumption | null;
  readonly textSettings?: IAiHarness["textSettings"];
}): Promise<AiAgentContext | AiRefused> {
  const { defaults, request, at, step } = options;
  const resumed = options.resumed ?? null;
  const agent = step.agent;

  // 1 · the defaults the request overrides outright
  const model = request.model || defaults.model;
  const budget = request.budget ?? defaults.budget;
  const instructions = request.instructions !== null ? request.instructions : defaults.instructions;

  // 2 · the enabled list, narrowed and never widened; none named is every tool the runtime serves
  let enabled = defaults.enabled === null ? aiToolListEverything() : aiToolListOf(defaults.enabled);
  if (request.tools !== null) {
    try {
      enabled = aiToolListNarrowed(enabled, request.tools);
    } catch (error) {
      if (error instanceof AiToolNotListed) {
        return requestError(AiRefusalStage.Tools, "tool_not_enabled", `this session does not enable ${JSON.stringify([...error.names])}`);
      }
      throw error;
    }
  }

  // 2b · routing: a request lowers the agent's, never raises it, and a routing model must be one that exists
  const routing = request.routing ?? defaults.routing;
  if (aiGraphRoutingLevel(routing) > aiGraphRoutingLevel(defaults.routing)) {
    return requestError(
      AiRefusalStage.Routing,
      "routing_not_allowed",
      `this session routes by ${defaults.routing}; a request may lower that, not raise it to ${routing}`,
    );
  }
  const routingModel = request.routingModel || defaults.routingModel;
  if (routing === AiGraphRouting.Assistant && routingModel !== null) {
    const probe = await step.generator.textSettings(routingModel);
    if (isAiCallError(probe)) {
      return { refused: true, error: probe, stage: AiRefusalStage.Routing };
    }
  }

  // 2c · what runs without asking: a request lowers the agent's level, never raises it
  let autoApprove = defaults.autoApprove;
  if (request.autoApprove !== null) {
    if (defaults.autoApprove === null || aiToolAccessRank(request.autoApprove) > aiToolAccessRank(defaults.autoApprove)) {
      return requestError(
        AiRefusalStage.Tools,
        "auto_approve_not_allowed",
        `this session auto-approves ${defaults.autoApprove ?? "nothing"}; ` +
          `a request may lower that, not raise it to ${request.autoApprove}`,
      );
    }
    autoApprove = request.autoApprove;
  }
  step.caller = request.caller;
  step.autoApprove = autoApprove;

  // 2c' · the permissions: a request narrows the agent's mode and rules, never widens them
  const permissions = aiPermissionSettingsNarrowed(defaults.permissions, request.permissions);
  if (typeof permissions === "string") {
    return requestError(AiRefusalStage.Tools, "permissions_not_allowed", permissions);
  }
  step.permissions = permissions;
  step.toolAccess =
    defaults.toolAccess === null
      ? request.toolAccess
      : request.toolAccess === null
        ? defaults.toolAccess
        : aiToolAccessRank(request.toolAccess) < aiToolAccessRank(defaults.toolAccess)
          ? request.toolAccess
          : defaults.toolAccess;

  // 2d · whether a person who cannot be held for is waited for: a request may turn suspending off, never on
  const wait = resolveWaitSettings(defaults.wait);
  if (request.suspend === true && !wait.suspend) {
    return requestError(
      AiRefusalStage.Arguments,
      "suspend_not_allowed",
      "this session does not suspend: a request may only turn it off",
    );
  }
  const suspend = wait.suspend && request.suspend !== false;
  step.suspend = suspend;
  step.waitSeconds = wait.deadlineSeconds;
  if (resumed !== null && !suspend) {
    return requestError(
      AiRefusalStage.Arguments,
      "resume_not_enabled",
      "this session does not suspend, so it has no suspended turn to resume",
    );
  }

  // 3 · native harness settings when supplied, otherwise the catalogue defaults used by `text()`
  const values = { ...defaults.settings, ...request.settings };
  const resolvedSettings = await options.textSettings?.(model, values) ?? await step.generator.textSettings(model, values);
  if (isAiCallError(resolvedSettings)) {
    return { refused: true, error: resolvedSettings, stage: AiRefusalStage.Settings };
  }
  const settings = aiContextSettingsLifted(resolvedSettings, request.operations ?? defaults.operations);

  // 4 · the history: the whole transcript of the response, or the context, this one continues. It is trusted as given: its
  // `step` records (an `AiApproval` that approves a tool for the session, a repair, a summary) count, so `context` must come
  // from the caller's own store, never from anything a user can write.
  let history: readonly AiMessage[] = [];
  const previous = request.previous;
  let tail: readonly AiMessage[] = []; // a resumed turn's own messages after its user message
  if (resumed !== null) {
    const problem = resumable(resumed, request);
    if (problem !== null) {
      return problem;
    }
    history = resumed.messages.slice(0, resumed.suspension.turnStart);
    tail = resumed.messages.slice(resumed.suspension.turnStart + 1);
  } else if (previous !== null && request.context !== null) {
    return requestError(
      AiRefusalStage.History,
      "previous_and_context",
      "continue from a response (`previous`) or a context, not both",
    );
  }
  if (request.context !== null) {
    const open = aiMessagesOpenToolUseIds(request.context.messages);
    if (open.length > 0) {
      return requestError(
        AiRefusalStage.History,
        "context_has_open_calls",
        `the context ends mid-batch: ${JSON.stringify([...open].sort())} have no result`,
      );
    }
    history = request.context.messages;
  } else if (previous !== null) {
    if (previous.agent.id !== agent.id) {
      return requestError(AiRefusalStage.History, "foreign_previous", `${previous.id} is agent ${previous.agent.id}'s`);
    }
    if (previous.context === null) {
      return requestError(
        AiRefusalStage.History,
        "previous_without_context",
        `${previous.id} was refused; nothing to continue`,
      );
    }
    const openInPrevious = aiMessagesOpenToolUseIds(previous.context.messages);
    if (openInPrevious.length > 0) {
      // a harness that ended without closing its calls: not a history to continue
      return requestError(
        AiRefusalStage.History,
        "previous_has_open_calls",
        `${previous.id} ends mid-batch: ${JSON.stringify([...openInPrevious].sort())} have no result`,
      );
    }
    history = previous.context.messages;
  }

  // 4b · a history is named whatever built it, and it keeps the conversation it belongs to
  const [given, inherited] = conversationIds(request);
  if (given !== null && inherited !== null && given !== inherited) {
    return requestError(
      AiRefusalStage.History,
      "conversation_id_mismatch",
      `this history belongs to conversation '${inherited}', not '${given}'`,
    );
  }
  history = named(history, step.ids);

  // 5 · the user message, named
  let user: AiMessage;
  try {
    user =
      typeof request.input !== "string" ? request.input : aiMessageFromText(AiRole.USER, request.input);
  } catch (error) {
    return requestError(AiRefusalStage.Input, "invalid_request", `input: ${describe(error)}`);
  }
  if (user.role !== AiRole.USER) {
    return requestError(
      AiRefusalStage.Input,
      "invalid_request",
      `a request's input is a user message, not ${user.role.value}`,
    );
  }
  if (user.caller !== null && request.caller !== null && !sameCaller(user.caller, request.caller)) {
    return requestError(
      AiRefusalStage.Input,
      "caller_mismatch",
      `the message is from '${user.caller.id}' and the request is for '${request.caller.id}': one message has one author`,
    );
  }
  if (user.caller === null && request.caller !== null) {
    user = aiMessageWithCaller(user, request.caller);
  }
  if (user.id === null) {
    user = aiMessageWithId(user, step.ids());
  }
  if (resumed !== null) {
    // the turn's own user message, exactly as it was stored
    user = resumed.messages[resumed.suspension.turnStart] as AiMessage;
  } else {
    // a fact the system text does not carry (the given folders), told here when it changed since the history last said it
    user = aiMessageWithTurnNotes(user, history, defaults.note);
  }

  // 6 · the tools: listed from the runtime once; an enabled tool it does not serve is left out
  const requested = request.tools !== null ? request.tools : (defaults.enabled ?? []);
  // a person who cannot be held for is still asked, by suspending
  const asked = step.approver !== null || suspend;
  // an autonomous run asks nobody
  const questions = asked && !aiPermissionSettingsAutonomous(permissions);
  // the lazy catalog: the tools of an `on_demand` server or an on-demand skill (`SKILL_TURN_TOOLS`) wait until loaded; what the session loaded before is offered again
  const servers = step.catalog?.servers() ?? [];
  const takenBefore = skillsLoadedIn([...history, user, ...tail]);
  const skillToolOwner = new Map<string, string>();
  for (const skill of defaults.skills) {
    if (skill.loading !== "on_demand") continue;
    for (const toolName of SKILL_TURN_TOOLS[skill.name] ?? []) {
      if (!skillToolOwner.has(toolName)) skillToolOwner.set(toolName, skill.name);
    }
  }
  const mcpServerOf = step.catalog?.serverOf(servers) ?? null;
  const serverOf = (toolName: string) => {
    const mcp = mcpServerOf?.(toolName) ?? null;
    if (mcp !== null) return mcp;
    const owner = skillToolOwner.get(toolName);
    return owner === undefined ? null : { id: `skill:${owner}`, onDemand: true, viaSkill: true };
  };
  const alreadyLoaded = new Set<string>(loadedIn([...history, user, ...tail]));
  for (const skillName of takenBefore) {
    for (const toolName of SKILL_TURN_TOOLS[skillName] ?? []) alreadyLoaded.add(toolName);
  }
  const toolset = await resolveTools(step.tools, enabled, {
    ...(step.catalog === null && skillToolOwner.size === 0 ? {} : { catalog: { serverOf, loaded: alreadyLoaded } }),
    canApprove: asked,
    autoApprove,
    permissions,
    caller: request.caller,
    named: requested,
    clientTools: questions ? [askUserQuestionSpec()] : [],
  });

  step.catalog?.bind(step.emit.conversationId, toolset, servers);
  // `skills` op `list` reads the skills this transcript shows as taken, so it is right after a resume
  step.skillsTaken?.bind(step.emit.conversationId, takenBefore);
  step.skillsTaken?.bindToolset(step.emit.conversationId, toolset);

  // 7 · the turn, the system message, and the context, all through their constructors
  let spend = AiTurnSpendSchema.parse({});
  if (resumed !== null) {
    // the time it waited is held, as a person's time always is: it is not spent
    const waited = Math.max(0, Math.round(at.getTime() - resumed.suspension.since.getTime()));
    spend = aiTurnSpendWithHeld(resumed.suspension.spend, waited);
  }
  let context: AiAgentContext;
  try {
    const turn = AiTurnContextSchema.parse({
      turnId: request.turnId,
      messages: [user, ...tail],
      settings,
      caller: request.caller,
      spend,
      startedAt: resumed !== null ? resumed.suspension.startedAt : at,
      // a resumed turn has its record: never recalled again
      recall: resumed === null ? request.recall : null,
    });
    const system = instructions ? aiMessageFromText(AiRole.SYSTEM, instructions, { id: step.ids() }) : null;
    context = AiAgentContextSchema.parse({
      system,
      messages: [...history, user, ...tail],
      tools: [...toolset.specs.values()].map((spec) => spec.tool),
      settings,
      conversationId: step.emit.conversationId,
      skills: defaults.skills,
      turn,
      budget,
    });
  } catch (error) {
    return requestError(AiRefusalStage.Context, "invalid_context", describe(error));
  }

  // 8 · the tools for the run, and the events, only once all of it held
  step.toolset = toolset;
  step.routing = routing;
  step.routingModel = routingModel;
  if (resumed !== null) {
    const answers = answersOf(resumed, request.caller);
    step.resolutions = answers;
    step.outstanding = new Map(resumed.suspension.waiting.map((w) => [w.ask.id, w] as const));
    for (const resolution of resumed.resolutions) {
      if (aiResolutionKind(resolution) !== "redirect") {
        continue;
      }
      // a new goal: a steer, applied first
      const redirect = resolution as Extract<AiResolution, { kind: "redirect" }>;
      step.steering.submit(
        aiSteer(AiAgentCommandName.Redirect, redirect.message, {
          reason: redirect.reason,
          by: redirect.by ?? request.caller?.id ?? null,
          ref: redirect.ref,
        }),
      );
    }
    await emitEvent(step, AiTurnResumedEvent, {
      node: resumed.suspension.node,
      step: aiTurnContextStep(context.turn),
      waitedMs: spend.heldMs - resumed.suspension.spend.heldMs,
      resolved:
        abandons(resumed) || resumed.resolutions.some((r) => aiResolutionKind(r) === "redirect")
          ? resumed.suspension.waiting.map((w) => w.ask.id)
          : [...answers.keys()],
    });
    return context;
  }
  await emitEvent(step, AiRequestReceivedEvent, {
    agent,
    modelId: model,
    budget,
    enabled: [...toolset.specs.keys()],
    userMessageId: user.id as string,
    previousId: previous !== null ? previous.id : null,
    metadata: request.metadata,
    routing,
    routingModel,
    autoApprove,
    permissions: Object.keys(permissions).length > 0 ? permissions : null,
    withheld: toolset.withheld,
  });
  await emitEvent(step, AiTurnStartedEvent, { step: 0 });
  await emitEvent(step, AiMessageAppendedEvent, {
    message: user,
    index: history.length,
    producedBy: AiMessageSource.Request,
  });
  return context;
}

function sameCaller(a: AiCaller, b: AiCaller): boolean {
  return a.id === b.id && a.name === b.name && a.kind === b.kind;
}

// ── resume: what a suspended turn is given back ────────────────────────────────

/** Whether the suspended turn is given up (`AiCancelResume`): it is closed `canceled`, and nothing else is looked at. */
export function abandons(resumed: AiResumption): boolean {
  return resumed.resolutions.some((r) => aiResolutionKind(r) === "cancel");
}

/** The answers and expiries of a resume, by ask id. An answer that says no one gave it is the caller's, as a hold's is. */
function answersOf(resumed: AiResumption, caller: AiCaller | null): Map<string, AiAnswer | AiExpired> {
  const found = new Map<string, AiAnswer | AiExpired>();
  for (const resolution of resumed.resolutions) {
    const kind = aiResolutionKind(resolution);
    if (kind === "answer") {
      let answer = resolution as AiAnswer;
      if (answer.by === null && caller !== null) {
        answer = { ...answer, by: caller.id };
      }
      if (!found.has(answer.askId)) {
        found.set(answer.askId, answer);
      }
    } else if (kind === "expired") {
      const expired = resolution as AiExpired;
      if (!found.has(expired.askId)) {
        found.set(expired.askId, expired);
      }
    }
  }
  return found;
}

/**
 * Why the suspended turn cannot be taken up with what it was given: a transcript that is not this turn's, a call it waits on
 * that is not open in it, or a resolution that answers nothing the turn waits on or does not fit the ask.
 */
function resumable(resumed: AiResumption, request: AiAgentRequest): AiRefused | null {
  const suspension = resumed.suspension;
  const messages = resumed.messages;
  const first = suspension.turnStart;
  const opening = messages[first];
  if (first >= messages.length || opening === undefined || opening.role !== AiRole.USER || opening.id !== suspension.userMessageId) {
    return requestError(
      AiRefusalStage.History,
      "transcript_not_this_turn",
      `the transcript does not hold turn ${suspension.turnId} from message ${first}: its user message is ` +
        `'${suspension.userMessageId}'`,
    );
  }
  if (messages.slice(first).some((message) => message.id === null)) {
    return requestError(
      AiRefusalStage.History,
      "turn_message_without_id",
      "every message of a suspended turn has an id",
    );
  }
  const openCalls = new Set(
    callsOf(messages.slice(first), { step: 0 })
      .filter((call) => call.state === AiToolCallState.Pending)
      .map((call) => call.toolUseId),
  );
  for (const waiting of suspension.waiting) {
    if (!openCalls.has(waiting.call.toolUseId)) {
      return requestError(
        AiRefusalStage.History,
        "waiting_call_not_open",
        `the turn waits on '${waiting.call.toolUseId}', which is not an open call of the transcript`,
      );
    }
  }
  const seen = new Map<string, AiResolution>();
  for (const resolution of resumed.resolutions) {
    const kind = aiResolutionKind(resolution);
    if (kind === "cancel" || kind === "redirect") {
      if (kind === "redirect") {
        const redirect = resolution as Extract<AiResolution, { kind: "redirect" }>;
        if (redirect.message.role !== AiRole.USER) {
          return requestError(AiRefusalStage.Resolutions, "redirect_not_a_user_message", "a redirect says a user message");
        }
      }
      continue;
    }
    const answered = resolution as AiAnswer | AiExpired;
    const waiting = suspension.waiting.find((w) => w.ask.id === answered.askId) ?? null;
    if (waiting === null) {
      return requestError(
        AiRefusalStage.Resolutions,
        "resolution_not_outstanding",
        `'${answered.askId}' is not something turn ${suspension.turnId} waits on`,
      );
    }
    if (kind === "answer") {
      const answer = resolution as AiAnswer;
      if (answer.by === null && request.caller === null) {
        return requestError(
          AiRefusalStage.Resolutions,
          "answer_without_giver",
          "an answer says no one gave it, and the request has no caller: an approval is never unattributed",
        );
      }
      try {
        checkAnswer(waiting.ask, answer);
      } catch (error) {
        if (error instanceof AiAnswerInvalid) {
          return requestError(AiRefusalStage.Resolutions, "invalid_answer", `${answer.askId}: ${error.message}`);
        }
        throw error;
      }
    }
    const prior = seen.get(answered.askId);
    if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(resolution)) {
      return requestError(
        AiRefusalStage.Resolutions,
        "conflicting_resolutions",
        `'${answered.askId}' is resolved twice, differently`,
      );
    }
    seen.set(answered.askId, resolution);
  }
  return null;
}

// ── end: the last context becomes the response ─────────────────────────────────

/**
 * The response, from the last context; or, with no context, the response to a refused request. A suspended run is not ended:
 * its response carries the suspension, and `turn.ended` is not announced.
 */
export async function end(options: {
  readonly agent: AiAgentIdentity;
  readonly turnId: string;
  readonly model: string;
  readonly status: AiTurnOutcome;
  readonly createdAt: Date;
  readonly step: AiGraphStep;
  readonly context?: AiAgentContext | null;
  readonly error?: AiCallError | null;
  readonly exhaustedBy?: AiBudgetDimension | null;
  readonly reason?: string | null;
  readonly previousId?: string | null;
  readonly metadata?: Readonly<Record<string, string>> | null;
  readonly suspension?: AiSuspension | null;
  readonly cause?: AiTurnCause | null;
}): Promise<AiAgentResponse> {
  const { agent, turnId, model, status, createdAt, step } = options;
  const error = options.error ?? null;
  const reason = options.reason ?? null;
  const previousId = options.previousId ?? null;
  const suspension = options.suspension ?? null;
  const exhaustedBy = options.exhaustedBy ?? null;
  let cause = options.cause ?? null;
  const now = aiGraphStepNow(step);
  const given = options.context ?? null;
  if (given === null) {
    cause = cause ?? safeCauseOfEnd(status, { source: "agent.request", error, reason });
    return AiAgentResponseSchema.parse({
      id: turnId,
      agent,
      previousId,
      conversationId: step.emit.conversationId,
      caller: step.emit.caller,
      status,
      error,
      cause,
      model,
      createdAt,
      endedAt: now,
      metadata: { ...options.metadata },
      seq: step.emit.seq,
    });
  }

  const elapsed = Math.round(elapsedSeconds(given, now) * 1000);
  const context = aiAgentContextWithTurn(given, { spend: aiTurnSpendWithElapsed(given.turn.spend, elapsed) });
  if (cause === null && suspension === null) {
    // every end is labelled; building the label never throws
    cause = safeCauseOfEnd(status, { source: "agent", error, exhaustedBy, reason, context });
  }
  const turn = context.turn;
  // failed attempts a repair replaced: the caller sees the turn as the model did
  const hidden = hiddenIds(context.messages);
  const sent = turn.messages.slice(1).filter((message) => message.role.sent && !(message.id !== null && hidden.has(message.id)));
  const last = sent.length > 0 ? (sent[sent.length - 1] as AiMessage) : null;
  const answer = status === AiTurnOutcome.Completed && last !== null && last.role === AiRole.ASSISTANT ? last : null;
  if (suspension === null) {
    await emitEvent(step, AiTurnEndedEvent, {
      state: status,
      spend: turn.spend,
      answerMessageId: answer !== null ? answer.id : null,
      exhaustedBy,
      reason,
      error,
      cause,
    });
  }
  return AiAgentResponseSchema.parse({
    id: turnId,
    agent,
    previousId,
    conversationId: step.emit.conversationId,
    caller: step.emit.caller,
    status,
    exhaustedBy,
    error,
    reason,
    cause,
    model: context.settings.modelId,
    output: sent,
    answer,
    usage: turn.spend.usage,
    spend: turn.spend,
    createdAt,
    endedAt: now,
    metadata: { ...options.metadata },
    context,
    seq: step.emit.seq,
    suspension,
  });
}

