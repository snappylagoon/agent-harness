
import { AiAgentConfigSchema } from "@agent-harness/agent/records/AgentConfig";
import { assertNever } from "@agent-harness/core";
import { type AiCaller, AiCallerKind } from "@agent-harness/core/Caller";
import { newId } from "@agent-harness/core/Ids";
import { type AiMessage, AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { SessionRefused } from "../Errors";
import {
  DEFAULT_QUEUE_COALESCE,
  QueueEditOutcome,
  RequestEventKind,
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
  for (const request of await uow.requests.queued(session.id)) {
    if (requestHasUnresolvedAttempt(request)) {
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
  const first = live[0];
  if (first === undefined) {
    return null;
  }
  const settings = await loadRunSettings(env, session);
  const group: SessionRequest[] = [first];
  if ((settings.config.queue?.coalesce ?? DEFAULT_QUEUE_COALESCE) && !first.options["external_ref"] && requestOriginOf(first.options) === null) {
    for (const request of live.slice(1)) {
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
  const given = first.options;
  const caller: AiCaller = first.content.caller ?? {
    id: first.authorId,
    name: null,
    kind: first.authorKind === AiCallerKind.Service ? AiCallerKind.Service : AiCallerKind.User,
  };
  const clientData = given["client_data"] as Record<string, unknown> | undefined;
  const asked = newTurnRequest({
    caller,
    message: merged(group),
    settings: given["settings"] ? AiAgentConfigSchema.parse(given["settings"]) : null,
    instructions: (given["instructions"] as string | null | undefined) ?? null,
    stream: (given["stream"] as boolean | undefined) ?? true,
    metadata: { ...((given["metadata"] as Record<string, string> | null | undefined) ?? {}) },
    agent: given["agent"] ? AgentSpecSchema.parse(given["agent"]) : null,
    traceparent: (given["traceparent"] as string | null | undefined) ?? null,
    clientData: clientData ? { ...clientData } : {},
  });
  const wanted = first.timelineId ?? session.activeTimelineId;
  const timeline = wanted !== null ? await uow.timelines.get(wanted) : null;
  if (timeline === null || timeline.sessionId !== session.id) {
    throw new SessionRefused("timeline_not_found", "the queue's request names no timeline of this session to run on");
  }
  let turn: SessionTurn;
  try {
    turn = await createTurn(env, session, timeline, asked, {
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
  for (const request of group.slice(0, -1)) {
    request.coalescedIntoId = survivor.id;
    request.appliedToTurnId = turn.id;
    request.appliedAt = now;
    await uow.requests.move(request, RequestEventKind.Coalesce);
  }
  survivor.appliedToTurnId = turn.id;
  survivor.appliedAt = now;
  await uow.requests.move(survivor, RequestEventKind.Apply);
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
