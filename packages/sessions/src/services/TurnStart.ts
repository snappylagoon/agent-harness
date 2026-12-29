
import { type AiAgentConfig, AiAgentConfigSchema, aiAgentConfigOverriddenBy } from "@agent-harness/agent";
import { aiAgentConfigNarrowedBy } from "@agent-harness/agent/Authoring";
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
import { cancelCheckpoint } from "./SessionCheckpoints";
import { noteNewTurnOf } from "./SessionFactsJob";
import { type TurnRequest, turnRequestStored } from "./TurnRequest";
import type { RunSettings } from "./TurnTypes";
import { type SessionEnv, requireState } from "./Support";

/** How far up the tree a child session looks for the settings it compacts with. */
const SETTINGS_DEPTH = 8;

/**
 * A child session compacts with the settings of the session tree, read now: its parent's, unless it sets its own.
 */
async function withTreeCompaction(env: SessionEnv, session: Session, config: SessionConfig, depth: number): Promise<SessionConfig> {
  if (session.parentSessionId === null || depth >= SETTINGS_DEPTH) {
    return config;
  }
  const parent = await env.uow.sessions.get(session.parentSessionId);
  if (parent === null) {
    return config;
  }
  const up = (await loadRunSettings(env, parent, depth + 1)).config.operations;
  if (up?.compaction === undefined && up?.summaries?.operations?.turn === undefined) {
    return config;
  }
  const own = config.operations;
  const turn = own?.summaries?.operations?.turn ?? up.summaries?.operations?.turn;
  const compaction = own?.compaction ?? up.compaction;
  return {
    ...config,
    operations: {
      ...own,
      ...(compaction === undefined ? {} : { compaction }),
      ...(turn === undefined ? {} : { summaries: { ...own?.summaries, operations: { ...own?.summaries?.operations, turn } } }),
    },
  };
}

export async function loadRunSettings(env: SessionEnv, session: Session, depth = 0): Promise<RunSettings> {
  const typeLayer = await env.uow.sessionTypes.latestSettings(session.sessionType);
  const sessionLayer = await env.uow.sessionSettings.latest(session.id);
  const binding = await activeBindingOf(env.uow, session.id);
  return {
    config: await withTreeCompaction(env, session, effectiveSessionConfig(typeLayer, sessionLayer, agentLayerOf(binding)), depth),
    binding,
    runtime: effectiveRuntime(typeLayer, sessionLayer),
    typeSettingsVersion: typeLayer !== null ? typeLayer.version : null,
    sessionSettingsVersion: sessionLayer !== null ? sessionLayer.version : null,
  };
}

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
  const capped = Math.max(left, 0.00000001);
  return aiAgentConfigOverriddenBy(settings, AiAgentConfigSchema.parse({ budget: { maxCostUsd: capped } }));
}

export function withSessionOperations(settings: AiAgentConfig, config: SessionConfig): AiAgentConfig {
  return config.operations === undefined ? settings : aiAgentConfigOverriddenBy(settings, AiAgentConfigSchema.parse({ operations: config.operations }));
}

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
  if (labelModel !== undefined) {
    const modelOnly = AiAgentConfigSchema.safeParse({ generation: { text: { model: labelModel } } });
    if (modelOnly.success) {
      return aiAgentConfigOverriddenBy(settings, modelOnly.data);
    }
  }
  return settings;
}

export function withFactLabels(settings: AiAgentConfig, labels: FactLabels): AiAgentConfig {
  const memory = settings.operations?.memory;
  const extract = memory?.operations?.extract;
  const given = { ...extract, options: { ...extract?.options, labels } };
  return { ...settings, operations: { ...settings.operations, memory: { ...memory, operations: { ...memory?.operations, extract: given } } } };
}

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
    readonly starter?: TurnActor | null;
    readonly skillLoad?: SkillLoad;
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
    lastEventAt: now,
    request: turnRequestStored({ ...request, queuedAt: now }),
    metadata: { ...request.metadata },
    trigger: request.metadata["trigger"] ?? null,
    jobId: request.metadata["job_id"] ?? null,
    tenant: session.tenant,
    externalRef: options.externalRef ?? null,
  });
  if (options.skillLoad !== undefined && (options.skillLoad.skills.length > 0 || options.skillLoad.unresolved.length > 0)) {
    turn.snapshot = { skill_loaded: options.skillLoad };
  }
  if (options.starter !== undefined && options.starter !== null) {
    await uow.turnActions.append(
      newSessionTurnAction({ sessionId: session.id, turnId: turn.id, kind: TurnActionKind.Start, actorId: options.starter.id, actorKind: options.starter.kind }),
    );
  }
  await uow.turns.add(turn);
  await uow.timelines.append({ timelineId: timeline.id, turnId: turn.id, depth: turn.depth });
  cancelCheckpoint(session.id, timeline.id);
  noteNewTurnOf(session.id);
  if (options.activate === true) {
    session.activeTimelineId = timeline.id;
  }
  session.updatedAt = now;
  await uow.sessions.save(session);
  return turn;
}

export type SkillLoad = { readonly skills: readonly { readonly name: string; readonly size: number }[]; readonly unresolved: readonly string[] };

function latestOnTurns(turns: readonly SessionTurn[]): AgentSpec | null {
  for (const turn of [...turns].reverse()) {
    const spec = specOf(turn);
    if (spec !== null) {
      return spec;
    }
  }
  return null;
}
