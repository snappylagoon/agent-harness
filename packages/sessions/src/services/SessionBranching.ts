/**
 * Branching: `branchIn` (inside a session, for regenerate and edit) and `branchFromMessage` (into a new session). Neither
 * generates anything.
 *
 * A **branch** stays inside one session, so it shares the rows: the new timeline copies membership (which turns it holds,
 * in order) and never the turns. `regenerate` and `edit` are branches that go on to run the loop. Regenerating or editing
 * turn T replaces T, so the shared prefix ends at T's parent. `SessionTimeline.branchedFromTurnId` is that last shared
 * turn, and null for a branch that shares nothing.
 *
 * **Branch from message** crosses into a new session with its own settings and owner, so it copies the turns
 * and their messages onto a new root timeline, through the turn of the selected assistant message, and leaves the source
 * untouched. Each copied turn gets its own edges. What it does not copy is what only the source earned: ratings (people's
 * reactions to the source), summaries and memory (regenerable, and about the source's branches), and call rows (lifecycle
 * bookkeeping: the copied messages carry every call's outcome). The files the copied messages reference are copied as rows of
 * the new session (same blob), and the references rewritten (`SessionFileBranch.ts`).
 */

import { type AiCaller, newId, AiRole } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import {
  BranchReason,
  type Session,
  type SessionTimeline,
  type SessionTurn,
  newSession,
  newSessionTimeline,
  sessionTurnStateTerminal,
} from "../records";
import { endsOfTurn, writeTurnEdges } from "../TurnEdges";
import { FileCopies } from "./SessionFileBranch";
import { copySessionSettings } from "./SessionSettings";
import { type SessionEnv, loadSession, sessionEmbeddingOf, timelineOf } from "./Support";

// ── branch ─────────────────────────────────────────────────────────────────────

export type BranchInOutput = {
  /** Not made active: that is for whoever goes on to use it. */
  readonly timeline: SessionTimeline;
  /** How many turns it holds from its parent: the prefix, copied as membership. */
  readonly sharedTurns: number;
  /** The turn answered again (read here, so the caller need not read it twice). */
  readonly target: SessionTurn;
  /** The last turn the branch shares (the target's parent); null when it shares nothing. */
  readonly last: SessionTurn | null;
};

/** The branch itself, for a session that is already loaded, locked and checked: it shares the turns before the target. */
export async function branchIn(
  env: SessionEnv,
  session: Session,
  caller: AiCaller,
  options: {
    readonly source: SessionTimeline;
    readonly targetTurnId: string;
    readonly reason: BranchReason;
    /** The id the client chose for the new timeline (so it can draw the branch before the answer comes); a taken one is `timeline_exists`. */
    readonly timelineId?: string | null;
  },
): Promise<BranchInOutput> {
  const { source, targetTurnId, reason } = options;
  // point reads, not the whole timeline: the target, and with it the turn before it (depths run 1, 2, 3 ... on a timeline)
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
  // the last turn the branch shares is the target's parent; the first turn has none, and shares nothing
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

// ── branch from a message ──────────────────────────────────────────────────────

export type BranchFromMessageInput = {
  readonly caller: AiCaller;
  /** The source session: the caller needs View on it. */
  readonly sessionId: string;
  /** The assistant message that ends the copy: the final answer of its turn. */
  readonly messageId: string;
  /** The branch the message is on; the session's active one when left out. */
  readonly timelineId?: string | null;
  /** The source's title when left out. */
  readonly title?: string | null;
};

export type BranchFromMessageOutput = {
  readonly session: Session;
  /** Its root, holding the copies. */
  readonly timeline: SessionTimeline;
  readonly copiedTurns: number;
};

/**
 * A new session whose history is the source timeline's, copied through the turn of an assistant message (which must be
 * that turn's final answer: copying part of a turn would leave tool calls unanswered). The source is not touched and may
 * even be suspended; the new session survives the source's deletion, because it owns its rows.
 *
 * A message that is not on the timeline is `message_not_found`, whether it does not exist or belongs to another session.
 */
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
    // the same team's: its facts are that team's
    teamRef: source.teamRef,
  });
  await uow.sessions.add(branch);
  // the branch keeps the settings the source had: its own layer is copied (the type's is inherited as ever)
  await copySessionSettings(env, source.id, branch.id, input.caller);
  const root = newSessionTimeline({ sessionId: branch.id, branchReason: BranchReason.Root, createdBy: input.caller.id });
  await uow.timelines.add(root);
  // files the copied messages reference get rows of their own in the branch
  const files = new FileCopies(env, source, branch, input.caller.id);
  let parent: string | null = null;
  for (const original of turns) {
    const copy: SessionTurn = {
      ...original,
      id: newId(),
      sessionId: branch.id,
      originTimelineId: root.id,
      parentTurnId: parent,
      originTurnId: original.id,
      // the client's id names the turn it made, not a copy of it
      externalRef: null,
      metadata: { ...original.metadata },
      // the last copy says where the branch came from: the session's first turn of its own tells it (`Separators.ts`)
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
    // the copy is searchable from the start (its own edges, queued for embedding when the host has a model), not after a backfill
    await writeTurnEdges(uow, { turnId: copy.id, sessionId: branch.id, tenant: branch.tenant }, sessionEmbeddingOf(env)?.model ?? null);
    parent = copy.id;
  }
  branch.activeTimelineId = root.id;
  await uow.sessions.save(branch);
  return { session: branch, timeline: root, copiedTurns: turns.length };
}
