
import { type AiCaller, newId, AiRole } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import {
  BranchReason,
  type Session,
  type SessionTimeline,
  type SessionTurn,
  newSession,
  newSessionSummary,
  newSessionTimeline,
  sessionTurnStateTerminal,
  VectorOwnerKind,
  newEmbeddingJob,
} from "../records";
import { endsOfTurn, writeTurnEdges } from "../TurnEdges";
import { FileCopies } from "./SessionFileBranch";
import { copySessionProject } from "./SessionProjectBinding";
import { copySessionSettings } from "./SessionSettings";
import { type SessionEnv, loadSession, sessionEmbeddingOf, timelineOf } from "./Support";


export type BranchInOutput = {
  readonly timeline: SessionTimeline;
  readonly sharedTurns: number;
  readonly target: SessionTurn;
  readonly last: SessionTurn | null;
};

export async function branchIn(
  env: SessionEnv,
  session: Session,
  caller: AiCaller,
  options: {
    readonly source: SessionTimeline;
    readonly targetTurnId: string;
    readonly reason: BranchReason;
    readonly timelineId?: string | null;
  },
): Promise<BranchInOutput> {
  const { source, targetTurnId, reason } = options;
  const row = await env.uow.turns.get(targetTurnId);
  const page = row === null ? [] : (await env.uow.turns.onTimelinePage(source.id, { afterDepth: row.depth - 2, limit: 2 })).turns;
  const target = page.find((turn) => turn.id === targetTurnId);
  if (target === undefined) {
    throw new SessionRefused("turn_not_on_timeline", "that turn is not on the timeline being branched");
  }
  if (options.timelineId !== undefined && options.timelineId !== null && (await env.uow.timelines.get(options.timelineId)) !== null) {
    throw new SessionConflict("timeline_exists", "a timeline with that id exists already");
  }
  if (!sessionTurnStateTerminal(target.state)) {
    throw new SessionConflict("turn_not_terminal", "a turn that has not ended has nothing to branch from");
  }
  const first = page[0];
  const last: SessionTurn | null = first !== undefined && first.id !== target.id ? first : null;
  const timeline = newSessionTimeline({
    ...(options.timelineId !== undefined && options.timelineId !== null ? { id: options.timelineId } : {}),
    sessionId: session.id,
    parentTimelineId: source.id,
    branchedFromTurnId: last !== null ? last.id : null,
    branchReason: reason,
    createdBy: caller.id,
  });
  await env.uow.timelines.add(timeline);
  const shared = await env.uow.timelines.copyMembership(source.id, timeline.id, {
    throughDepth: last !== null ? last.depth : 0,
  });
  return { timeline, sharedTurns: shared, target, last };
}


export type BranchFromMessageInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly messageId: string;
  readonly timelineId?: string | null;
  readonly title?: string | null;
};

export type BranchFromMessageOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  readonly copiedTurns: number;
};

export async function branchFromMessage(env: SessionEnv, input: BranchFromMessageInput): Promise<BranchFromMessageOutput> {
  const source = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, source, input.timelineId);
  const held = [...(await env.uow.turns.onTimeline(timeline.id))];
  const holding = new Set(await env.uow.messages.turnsOf([input.messageId]));
  const at = held.findIndex((one) => holding.has(one.id));
  const turn = held[at];
  const stored = turn === undefined ? null : await env.uow.messages.get(turn.id, input.messageId);
  if (turn === undefined || stored === null) {
    throw new SessionNotFound("message_not_found", "that message is not on the timeline");
  }
  if (stored.message.role !== AiRole.ASSISTANT) {
    throw new SessionRefused("not_an_assistant_message", "only an assistant message can be branched from");
  }
  if (!sessionTurnStateTerminal(turn.state)) {
    throw new SessionConflict("turn_not_terminal", "the turn of that message has not ended");
  }
  const ends = endsOfTurn(await env.uow.messages.ofTurns([turn.id]));
  if (ends === null || ends.last.messageId !== input.messageId) {
    throw new SessionRefused("not_a_final_answer", "only the final answer of a turn can be branched from");
  }
  const turns = held.slice(0, at + 1);
  const unfinished = turns.filter((one) => !sessionTurnStateTerminal(one.state));
  if (unfinished.length > 0) {
    throw new SessionConflict("turn_not_terminal", `${unfinished.length} of the turns to copy have not ended`);
  }

  const uow = env.uow;
  const title = input.title || null;
  const branch = newSession({
    agentRef: source.agentRef,
    tenant: source.tenant,
    sessionType: source.sessionType,
    ownerId: input.caller.id,
    title: title ?? source.title,
    titleRunId: title !== null ? null : source.titleRunId,
    forkedFromSessionId: source.id,
    forkedFromTurnId: turn.id,
    trigger: "fork",
    labels: { ...source.labels },
    teamRef: source.teamRef,
  });
  await uow.sessions.add(branch);
  await copySessionProject(env, source, branch, input.caller);
  await copySessionSettings(env, source.id, branch.id, input.caller);
  const root = newSessionTimeline({ sessionId: branch.id, branchReason: BranchReason.Root, createdBy: input.caller.id });
  await uow.timelines.add(root);
  const files = new FileCopies(env, source, branch, input.caller.id);
  let parent: string | null = null;
  const copiedIds = new Map<string, string>();
  for (const original of turns) {
    const copy: SessionTurn = {
      ...original,
      id: newId(),
      sessionId: branch.id,
      originTimelineId: root.id,
      parentTurnId: parent,
      originTurnId: original.id,
      externalRef: null,
      metadata: { ...original.metadata },
      snapshot: {
        ...original.snapshot,
        ...(original === turn ? { branched_from: { sessionId: source.id, timelineId: timeline.id, messageId: input.messageId } } : {}),
      },
      request: await files.json({ ...original.request }),
    };
    await uow.turns.add(copy);
    await uow.timelines.append({ timelineId: root.id, turnId: copy.id, depth: original.depth });
    for (const message of await uow.messages.ofTurns([original.id])) {
      await uow.messages.append({ ...message, turnId: copy.id, message: await files.message(message.message) });
    }
    await writeTurnEdges(uow, { turnId: copy.id, sessionId: branch.id, tenant: branch.tenant }, sessionEmbeddingOf(env)?.model ?? null);
    copiedIds.set(original.id, copy.id);
    parent = copy.id;
  }
  await copyTurnSummaries(env, branch, root.id, copiedIds);
  await copyCheckpoints(env, { sessionId: source.id, timelineId: timeline.id }, { sessionId: branch.id, timelineId: root.id }, copiedIds);
  branch.activeTimelineId = root.id;
  await uow.sessions.save(branch);
  return { session: branch, timeline: root, copiedTurns: turns.length };
}

/** Copies the turn summary rows to the copied turns. Message ids are kept by the copy, and the memories stay the same. */
async function copyTurnSummaries(env: SessionEnv, branch: Session, timelineId: string, copiedIds: ReadonlyMap<string, string>): Promise<void> {
  const model = sessionEmbeddingOf(env)?.model ?? null;
  for (const one of await env.uow.summaries.turnSummariesFor([...copiedIds.keys()])) {
    const { row, summaryStored } = await env.uow.summaries.putTurnSummary({
      turnId: copiedIds.get(one.turnId)!,
      timelineId,
      sessionId: branch.id,
      tenant: branch.tenant,
      ...(one.content === "" ? {} : { summary: one }),
      ...(one.extracted === null ? {} : { extraction: { through: one.extracted, memoryIds: one.memoryIds } }),
    });
    if (summaryStored && model !== null) {
      await env.uow.embeddingJobs.enqueue(newEmbeddingJob({ ownerKind: VectorOwnerKind.TurnSummary, ownerId: row.id, tenant: branch.tenant, model }));
    }
  }
}

/**
 * Copies the checkpoints of the source timeline whose covered turns and through turn were all copied.
 * Ids are mapped to the copied turns and revisions are renumbered from 1 in order; `createdAt` is kept.
 * branchIn needs no copy: it shares the turns, so the checkpoints of the timeline cover the same turn ids.
 */
async function copyCheckpoints(
  env: SessionEnv,
  from: { readonly sessionId: string; readonly timelineId: string },
  to: { readonly sessionId: string; readonly timelineId: string },
  copiedIds: ReadonlyMap<string, string>,
): Promise<void> {
  const oldestFirst = [...(await env.uow.summaries.revisions(from.sessionId, from.timelineId))].sort((a, b) => a.revision - b.revision);
  let revision = 0;
  for (const one of oldestFirst) {
    const through = copiedIds.get(one.throughTurnId);
    const covered = one.coveredTurnIds.map((id) => copiedIds.get(id));
    if (through === undefined || covered.length === 0 || covered.some((id) => id === undefined)) {
      continue;
    }
    revision += 1;
    await env.uow.summaries.add(
      newSessionSummary({
        ...one,
        id: newId(),
        sessionId: to.sessionId,
        timelineId: to.timelineId,
        throughTurnId: through,
        coveredTurnIds: covered as string[],
        revision,
      }),
    );
  }
}
