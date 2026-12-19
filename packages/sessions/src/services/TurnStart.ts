/** Steps ① to ③ of a turn: what the session can take, what a turn runs with, and writing the turn (`TurnRunner.ts` re-exports them). */

import { type AiAgentConfig, AiAgentConfigSchema, aiAgentConfigOverriddenBy } from "@agent-harness/agent";
import { aiAgentConfigNarrowedBy } from "@agent-harness/agent/records/AgentConfig";
import { type AiCaller, AiCallerKind, type FactLabels, IssueActorKind } from "@agent-harness/core";
import { SessionConflict, SessionRefused } from "../Errors";
import { hydrateTurns } from "../Hydrate";
import {
  type Session,
  type SessionConfig,
  SessionState,
  type SessionTimeline,
  type SessionTurn,
  SessionTurnState,
  TurnActionKind,
  newSessionTurn,
  newSessionTurnAction,
} from "../records";
import { activeBindingOf } from "../EffectiveAgent";
import { agentLayerOf, cappedOutput, effectiveRuntime, effectiveSessionConfig } from "../SettingsLadder";
import { type AgentSpec, specOf } from "../Spec";
import { type TurnRequest, turnRequestStored } from "./TurnRequest";
import type { RunSettings } from "./TurnTypes";
import { type SessionEnv, requireState } from "./Support";

export async function loadRunSettings(env: SessionEnv, session: Session): Promise<RunSettings> {
  const typeLayer = await env.uow.sessionTypes.latestSettings(session.sessionType);
  const sessionLayer = await env.uow.sessionSettings.latest(session.id);
  const binding = await activeBindingOf(env.uow, session.id);
  return {
    // code default < type < agent (the active binding) < session
    config: effectiveSessionConfig(typeLayer, sessionLayer, agentLayerOf(binding)),
    binding,
    runtime: effectiveRuntime(typeLayer, sessionLayer),
    typeSettingsVersion: typeLayer !== null ? typeLayer.version : null,
    sessionSettingsVersion: sessionLayer !== null ? sessionLayer.version : null,
  };
}

/**
 * Refuse, before anything is written, a turn the session cannot take now: it is closed, no agent source is there, a turn
 * is still running, or a limit of the session is reached. Returns the settings it read, for whoever goes on to run the turn.
 */
export async function ensureCanRun(env: SessionEnv, session: Session, given: RunSettings | null = null): Promise<RunSettings> {
  requireState(session, [SessionState.Active], "run a turn");
  if (env.agents === null) {
    throw new SessionRefused("no_agent_source", "this environment has no agent source: nothing can run a turn");
  }
  if (await env.uow.turns.inFlight(session.id)) {
    throw new SessionConflict("turn_in_flight", "a turn of this session is still running or waiting");
  }
  const settings = given ?? (await loadRunSettings(env, session));
  const limits = settings.config.limits ?? {};
  if (Object.values(limits).some((value) => value !== undefined)) {
    const used = await env.uow.turns.usage(session.id);
    const checks: readonly (readonly [string, number, number | undefined])[] = [
      ["maxTurns", used.turns, limits.maxTurns],
      ["maxTotalTokens", used.tokens, limits.maxTotalTokens],
      ["maxCostUsd", Number(used.costUsd), limits.maxCostUsd],
    ];
    for (const [name, spent, limit] of checks) {
      if (limit !== undefined && spent >= limit) {
        throw new SessionRefused(
          "limit_reached",
          `this session has reached its ${name} (${spent} of ${limit}): it takes no more turns`,
        );
      }
    }
  }
  return settings;
}

/**
 * What the loop runs the turn with: the session's agent settings, its model/reasoning labels, then the request's, and a
 * cost budget no wider than what the session has left of `limits.maxCostUsd` (its settled turns' cost), so one turn
 * cannot spend past it.
 */
export async function turnSettings(
  env: SessionEnv,
  session: Session,
  config: SessionConfig,
  request: TurnRequest,
): Promise<AiAgentConfig> {
  const base = withSessionLabels(
    withSessionOperations(config.agent ?? AiAgentConfigSchema.parse({}), config),
    session.labels,
    request.settings,
  );
  const settings = cappedOutput(aiAgentConfigNarrowedBy(base, request.settings), config.limits?.maxOutputTokens);
  const limit = config.limits?.maxCostUsd;
  if (limit === undefined) {
    return settings;
  }
  const left = limit - Number((await env.uow.turns.usage(session.id)).costUsd);
  const own = settings.budget?.maxCostUsd;
  if (own !== undefined && own !== null && own <= left) {
    return settings;
  }
  // `ensureCanRun` refuses a session with nothing left
  const capped = Math.max(left, 0.00000001);
  return aiAgentConfigOverriddenBy(settings, AiAgentConfigSchema.parse({ budget: { maxCostUsd: capped } }));
}

/** The agent's settings with the session's `operations` laid over the agent's own (the layers' merge: a group the session sets replaces field by field). */
export function withSessionOperations(settings: AiAgentConfig, config: SessionConfig): AiAgentConfig {
  return config.operations === undefined ? settings : aiAgentConfigOverriddenBy(settings, AiAgentConfigSchema.parse({ operations: config.operations }));
}

/**
 * The agent's settings with the session's `model` and `reasoning` labels laid over them so server-initiated turns
 * (`job_result`, `<delegate_question>`, `<parent_message>`, queued/CLI turns) stay on the session's chosen model and
 * reasoning. When `request` explicitly switches to a different model without specifying `reasoning`, the session's
 * previous `reasoning` label is not carried onto the new model.
 */
export function withSessionLabels(
  settings: AiAgentConfig,
  labels: Readonly<Record<string, string>>,
  request?: AiAgentConfig | null,
): AiAgentConfig {
  const labelModel = typeof labels.model === "string" && labels.model.trim() !== "" ? labels.model.trim() : undefined;
  const labelReasoning = typeof labels.reasoning === "string" && labels.reasoning.trim() !== "" ? labels.reasoning.trim() : undefined;
  if (labelModel === undefined && labelReasoning === undefined) {
    return settings;
  }
  const reqText = request?.generation?.text;
  const reqModel = typeof reqText?.model === "string" && reqText.model.trim() !== "" ? reqText.model.trim() : undefined;
  const switchingModel = reqModel !== undefined && reqModel !== labelModel;
  const includeReasoning = labelReasoning !== undefined && reqText?.reasoning === undefined && !switchingModel;
  const text: Record<string, string> = {
    ...(labelModel === undefined ? {} : { model: labelModel }),
    ...(includeReasoning ? { reasoning: labelReasoning } : {}),
  };
  if (Object.keys(text).length === 0) {
    return settings;
  }
  const parsed = AiAgentConfigSchema.safeParse({ generation: { text } });
  if (parsed.success) {
    return aiAgentConfigOverriddenBy(settings, parsed.data);
  }
  // An unrecognized reasoning label must never block the session's model from applying.
  if (labelModel !== undefined) {
    const modelOnly = AiAgentConfigSchema.safeParse({ generation: { text: { model: labelModel } } });
    if (modelOnly.success) {
      return aiAgentConfigOverriddenBy(settings, modelOnly.data);
    }
  }
  return settings;
}

/**
 * The settings with the label registry as the extraction's own argument (`labels`): the operation chooses among them. It is a
 * turn's data, not a setting a layer may write, so it goes in after the schema (`options.labels` of a layer is the mode only).
 */
export function withFactLabels(settings: AiAgentConfig, labels: FactLabels): AiAgentConfig {
  const memory = settings.operations?.memory;
  const extract = memory?.operations?.extract;
  const given = { ...extract, options: { ...extract?.options, labels } };
  return { ...settings, operations: { ...settings.operations, memory: { ...memory, operations: { ...memory?.operations, extract: given } } } };
}

/**
 * Steps ① to ③: refuse what the session cannot take, check the history, and write the turn after the last one on
 * `timeline`: `pending` for a worker to claim, or `running` and claimed by `claimFor` when the caller runs it itself. It
 * does not commit: whoever calls it commits, and until then the turn is not there for anyone else. `activate` makes
 * `timeline` the session's active one (a regeneration or an edit: the branch the person is now looking at). `externalRef`
 * is the client's id for the turn, unique in the session's tenant.
 */
/** Who an action is by: the host-decided actor of an authenticated caller (a person signed in, or a service acting as an agent). */
export type TurnActor = { readonly id: string; readonly kind: string };

export function actorOfCaller(caller: AiCaller): TurnActor {
  return { id: caller.id, kind: caller.kind === AiCallerKind.User ? IssueActorKind.Person : IssueActorKind.Agent };
}

export async function createTurn(
  env: SessionEnv,
  session: Session,
  timeline: SessionTimeline,
  given: TurnRequest,
  options: {
    readonly claimFor?: string | null;
    readonly activate?: boolean;
    readonly externalRef?: string | null;
    /** Who started it (the host's caller): written as the `start` action `turn.started` reads. Absent when nobody asked (no row: null actor). */
    readonly starter?: TurnActor | null;
    readonly skillLoad?: SkillLoad;
    /**
     * A freshly branched timeline: its last turn and the spec to carry, known by the caller. The history is not read again
     * (the prefix was checked when its turns ended) and the session was checked already, so this costs the same on a
     * session of 400 turns as on one of 4.
     */
    readonly branched?: { readonly head: SessionTurn | null; readonly spec: AgentSpec | null };
  } = {},
): Promise<SessionTurn> {
  const claimFor = options.claimFor ?? null;
  const uow = env.uow;
  let turns: readonly SessionTurn[] = [];
  let head: SessionTurn | null;
  if (options.branched !== undefined) {
    head = options.branched.head;
  } else {
    await ensureCanRun(env, session);
    const held = [...(await uow.turns.onTimeline(timeline.id))];
    hydrateTurns(held, await uow.messages.ofTurns(held.map((turn) => turn.id)));
    turns = held;
    head = held[held.length - 1] ?? null;
  }
  const now = env.clock.now();
  let request = given;
  if (request.agent === null) {
    // a message that names no spec (queued, or a steer a CLI turn did not take) runs with the timeline's latest; on a
    // coding timeline it is written on the turn, since that is what a worker routes on (the code sandbox runtime)
    const latest = options.branched !== undefined ? options.branched.spec : latestOnTurns(turns);
    if (latest !== null && latest.codeSandbox !== null) {
      request = { ...request, agent: latest };
    }
  }
  const turn = newSessionTurn({
    sessionId: session.id,
    originTimelineId: timeline.id,
    parentTurnId: head !== null ? head.id : null,
    depth: (head !== null ? head.depth : 0) + 1,
    state: claimFor === null ? SessionTurnState.Pending : SessionTurnState.Running,
    claimedBy: claimFor,
    startedAt: claimFor !== null ? now : null,
    // a pending turn's is when it was queued: `claimNext` takes the oldest first
    lastEventAt: now,
    request: turnRequestStored({ ...request, queuedAt: now }),
    metadata: { ...request.metadata },
    trigger: request.metadata["trigger"] ?? null,
    jobId: request.metadata["job_id"] ?? null,
    tenant: session.tenant,
    externalRef: options.externalRef ?? null,
  });
  if (options.skillLoad !== undefined && (options.skillLoad.skills.length > 0 || options.skillLoad.unresolved.length > 0)) {
    // what the message loaded: `TurnExecute` tells it once (`skill.loaded`) and keeps it
    turn.snapshot = { skill_loaded: options.skillLoad };
  }
  if (options.starter !== undefined && options.starter !== null) {
    // before `add`: a turn created running announces itself there, and reads the action
    await uow.turnActions.append(
      newSessionTurnAction({ sessionId: session.id, turnId: turn.id, kind: TurnActionKind.Start, actorId: options.starter.id, actorKind: options.starter.kind }),
    );
  }
  await uow.turns.add(turn);
  await uow.timelines.append({ timelineId: timeline.id, turnId: turn.id, depth: turn.depth });
  if (options.activate === true) {
    session.activeTimelineId = timeline.id;
  }
  session.updatedAt = now;
  await uow.sessions.save(session);
  return turn;
}

/** The skills the message of a turn loaded (name, size) and the typed ones nothing resolved. */
export type SkillLoad = { readonly skills: readonly { readonly name: string; readonly size: number }[]; readonly unresolved: readonly string[] };

/** The spec the latest turn on a timeline that names one was asked with. */
function latestOnTurns(turns: readonly SessionTurn[]): AgentSpec | null {
  for (const turn of [...turns].reverse()) {
    const spec = specOf(turn);
    if (spec !== null) {
      return spec;
    }
  }
  return null;
}
