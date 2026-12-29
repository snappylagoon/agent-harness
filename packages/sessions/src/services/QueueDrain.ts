
import { AiAgentConfigSchema } from "@agent-harness/agent/Authoring";
import { aiMessageSentText, assertNever, TurnTrigger } from "@agent-harness/core";
import { type AiCaller, AiCallerKind } from "@agent-harness/core/Authoring";
import { newId } from "@agent-harness/core/Authoring";
import { type AiMessage, AiMessageSchema, AiRole } from "@agent-harness/core/Authoring";
import { SessionRefused } from "../Errors";
import {
  DEFAULT_QUEUE_COALESCE,
  QueueEditOutcome,
  RequestEventKind,
  RequestOriginKind,
  TRUSTED_METADATA,
  type SessionRequest,
  SessionRequestKind,
  SessionRequestState,
  type Session,
  type SessionTurn,
  SessionState,
  requestHasUnresolvedAttempt,
  requestOriginOf,
} from "../records";
import { AgentSpecSchema } from "../Spec";
import { messageInputTokens } from "@agent-harness/core/PromptTokens";
import { queuedResultBudget, type ResultBatchBudget } from "./ResultBudget";
import { LeaseKind, leaseState, releaseLease } from "./QueueLeases";
import type { SessionEnv } from "./Support";
import { createTurn, loadRunSettings, newTurnRequest } from "./TurnRunner";
import type { SkillLoad } from "./TurnStart";
import { actorOfCaller } from "./TurnStart";

export function merged(group: readonly SessionRequest[]): AiMessage {
  const first = (group[0] as SessionRequest).content;
  if (group.length === 1) {
    return first;
  }
  const blocks = group.flatMap((request) => [...request.content.content]);
  return AiMessageSchema.parse({ id: newId(), role: AiRole.USER, content: blocks, caller: first.caller });
}

function resultScope(request: SessionRequest, session: Session): string | null {
  const origin = requestOriginOf(request.options);
  if (origin?.kind !== RequestOriginKind.AssignmentResult) return null;
  const options = request.options;
  const metadata = options["metadata"] as Record<string, unknown> | undefined;
  if (metadata?.[TRUSTED_METADATA.Trigger] !== TurnTrigger.JobResult ||
      metadata[TRUSTED_METADATA.JobId] !== origin.jobId) return null;
  // Job and call IDs belong to individual envelopes. Never reuse another
  // request's generation settings, caller, branch or continuation target.
  return JSON.stringify([
    request.authorKind, request.authorId, request.timelineId ?? session.activeTimelineId,
    metadata[TRUSTED_METADATA.OriginTurnId], metadata[TRUSTED_METADATA.ContinuesTurnId],
    options["settings"], options["instructions"], options["agent"], options["stream"],
    options["client_data"], options["traceparent"],
  ]);
}

function resultBatch(live: readonly SessionRequest[], session: Session, scope: string, barrier: number, budget: ResultBatchBudget): SessionRequest[] {
  const group: SessionRequest[] = [];
  let tokens = 0;
  let characters = 0;
  for (const request of live) {
    if (group.length === barrier || resultScope(request, session) !== scope) break;
    tokens += messageInputTokens(request.content);
    characters += aiMessageSentText(request.content).length + (group.length > 0 ? 1 : 0);
    // An indivisible oversized report gets ordinary single-request delivery.
    if (group.length > 0 && (tokens > budget.tokens || characters > budget.maxInputCharacters)) break;
    group.push(request);
  }
  return group;
}

/**
 * The order in which waiting requests start turns. A person asked for a steer to be said right away,
 * so one that its turn never took goes before every waiting message. Otherwise queue order stands.
 */
export function drainOrder(waiting: readonly SessionRequest[]): SessionRequest[] {
  const urgent = (request: SessionRequest): boolean =>
    request.kind === SessionRequestKind.Steer && requestOriginOf(request.options) === null;
  return [...waiting.filter(urgent), ...waiting.filter((request) => !urgent(request))];
}

export async function drainQueue(
  env: SessionEnv,
  session: Session,
  options: { readonly strict?: boolean } = {},
): Promise<SessionTurn | null> {
  const strict = options.strict ?? false;
  const uow = env.uow;
  if (
    session.state !== SessionState.Active ||
    (await uow.turns.inFlight(session.id))
  ) {
    return null;
  }
  const lease = await leaseState(env, session.id);
  switch (lease.kind) {
    case LeaseKind.Held:
      return null;
    case LeaseKind.Expired:
      await releaseLease(env, lease.lease, QueueEditOutcome.Expired);
      break;
    case LeaseKind.None:
      break;
    default:
      return assertNever(lease, "queue lease state");
  }
  const now = env.clock.now();
  const live: SessionRequest[] = [];
  let barrier = Infinity;
  for (const request of await uow.requests.queued(session.id)) {
    if (requestHasUnresolvedAttempt(request)) {
      if (live.length > 0) barrier = Math.min(barrier, live.length);
      continue;
    }
    if (request.expiresAt !== null && request.expiresAt.getTime() <= now.getTime()) {
      if (!(await uow.requests.move(request, RequestEventKind.Expire))) {
        continue;
      }
      if (env.onRequestExpired !== null) {
        await env.onRequestExpired(session, request);
      }
    } else if (request.kind === SessionRequestKind.Steer && request.options["when_idle"] === "refuse") {
      request.reason = "not_applied";
      if (!(await uow.requests.move(request, RequestEventKind.Drop))) {
        continue;
      }
    } else {
      live.push(request);
    }
  }
  const ordered = drainOrder(live);
  const first = ordered[0];
  if (first === undefined) {
    return null;
  }
  const settings = await loadRunSettings(env, session);
  const given = first.options;
  const caller: AiCaller = first.content.caller ?? {
    id: first.authorId,
    name: null,
    kind: first.authorKind === AiCallerKind.Service ? AiCallerKind.Service : AiCallerKind.User,
  };
  const clientData = given["client_data"] as Record<string, unknown> | undefined;
  const asked = newTurnRequest({
    caller,
    message: first.content,
    settings: given["settings"] ? AiAgentConfigSchema.parse(given["settings"]) : null,
    instructions: (given["instructions"] as string | null | undefined) ?? null,
    stream: (given["stream"] as boolean | undefined) ?? true,
    metadata: { ...((given["metadata"] as Record<string, string> | null | undefined) ?? {}) },
    agent: given["agent"] ? AgentSpecSchema.parse(given["agent"]) : null,
    traceparent: (given["traceparent"] as string | null | undefined) ?? null,
    clientData: clientData ? { ...clientData } : {},
  });
  const scope = resultScope(first, session);
  const group = scope === null || ordered.length === 1 ? [first] : resultBatch(ordered, session, scope, barrier,
    await queuedResultBudget(env, session, settings.config, first.timelineId ?? session.activeTimelineId, asked));
  if ((settings.config.queue?.coalesce ?? DEFAULT_QUEUE_COALESCE) && !first.options["external_ref"] && requestOriginOf(first.options) === null) {
    for (const request of ordered.slice(1)) {
      if (requestOriginOf(request.options) !== null || request.authorId !== first.authorId || request.authorKind !== first.authorKind) {
        break;
      }
      if (request.timelineId !== first.timelineId || request.options["external_ref"]) {
        break;
      }
      group.push(request);
    }
  }
  const survivor = group[group.length - 1] as SessionRequest;
  const wanted = first.timelineId ?? session.activeTimelineId;
  const timeline = wanted !== null ? await uow.timelines.get(wanted) : null;
  if (timeline === null || timeline.sessionId !== session.id) {
    throw new SessionRefused("timeline_not_found", "the queue's request names no timeline of this session to run on");
  }
  let turn: SessionTurn;
  try {
    turn = await createTurn(env, session, timeline, { ...asked, message: merged(group) }, {
      externalRef: (given["external_ref"] as string | null | undefined) ?? null,
      skillLoad: skillLoadOf(group),
      starter: actorOfCaller(caller),
    });
  } catch (error) {
    if (!(error instanceof SessionRefused)) {
      throw error;
    }
    if (strict) {
      throw error;
    }
    for (const request of group) {
      request.reason = error.code;
      await uow.requests.move(request, RequestEventKind.Drop);
    }
    // The refused message is gone; the next one in line takes its turn.
    return await drainQueue(env, session);
  }
  // Each result was delivered, including on an idempotent retry by job ID.
  // Only a person's coalesced messages have a single surviving request.
  for (const request of group) {
    const coalesced = scope === null && request !== survivor;
    if (coalesced) request.coalescedIntoId = survivor.id;
    request.appliedToTurnId = turn.id;
    request.appliedAt = now;
    await uow.requests.move(request, coalesced ? RequestEventKind.Coalesce : RequestEventKind.Apply);
  }
  return turn;
}

function skillLoadOf(group: readonly SessionRequest[]): SkillLoad {
  const skills: { name: string; size: number }[] = [];
  const unresolved: string[] = [];
  for (const request of group) {
    for (const one of (request.options["skills_loaded"] as { name: string; size: number }[] | undefined) ?? []) {
      if (!skills.some((seen) => seen.name === one.name)) {
        skills.push(one);
      }
    }
    for (const name of (request.options["unresolved"] as string[] | undefined) ?? []) {
      if (!unresolved.includes(name)) {
        unresolved.push(name);
      }
    }
  }
  return { skills, unresolved };
}

export async function dropQueue(env: SessionEnv, sessionId: string, reason: string): Promise<number> {
  let dropped = 0;
  for (const request of await env.uow.requests.queued(sessionId)) {
    if (requestHasUnresolvedAttempt(request)) {
      continue;
    }
    request.reason = reason;
    if (await env.uow.requests.move(request, RequestEventKind.Drop)) {
      dropped += 1;
    }
  }
  return dropped;
}

export async function afterTurnEnded(env: SessionEnv, sessionId: string): Promise<SessionTurn | null> {
  const session = await env.uow.sessions.get(sessionId, { lock: true });
  if (session === null) {
    return null;
  }
  return await drainQueue(env, session);
}
