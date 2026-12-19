/**
 * `readAgentSession`: the data `agent_session` shows about one session (the tool wiring and the text are elsewhere).
 *
 * It resolves a session id or a job id, asks the same access check the `session` tool's read op asks (`loadSession` with the
 * action `view`, then the host tenant: a missing session, a hidden one and one of another tenant all give the same
 * `SessionNotFound`), reads only the tail of the active timeline (turns from the end, as few as `last` messages need),
 * and derives the state with `agentSessionStateOf`. Nothing is dropped here: the renderer filters content parts.
 */
import { AGENT_SESSION_DEFAULT_LAST, AGENT_SESSION_MAX_LAST, AgentSessionDetail, AiErrorCode, AiRole, aiMessageText } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { aiJobStateTerminal, jobResultText } from "@agent-harness/agent";
import { agentSessionLineOf } from "./AgentSessionRender";
import type { AgentSessionView } from "./AgentSessionRender";
import { agentSessionStateOf } from "./AgentSessionState";
import { SessionNotFound, SessionRefused } from "./Errors";
import type { SessionJob, SessionTurn } from "./records";
import { SessionAction } from "./Access";
import { sessionTurnStateTerminal } from "./records";
import { NO_DELEGATE_NOTES } from "./services/DelegateLifecycle";
import { jobRecordOf } from "./services/SessionJobs";
import { loadSession } from "./services/Support";
import type { SessionEnv } from "./services/Support";

export type ReadAgentSessionInput = {
  /** A session id or a job id. */
  readonly target: string;
  readonly caller: AiCaller;
  /** The tenant the reader runs in: a session of another tenant is not found. */
  readonly tenant: string;
  readonly last?: number;
  readonly before?: string | null;
  readonly detail?: AgentSessionDetail;
};

type Place = { readonly depth: number; readonly sequence: number };

const positionOf = (place: Place): string => `${place.depth}.${place.sequence}`;
const encodeCursor = (place: Place): string => Buffer.from(`m:${positionOf(place)}`).toString("base64url");

function decodeCursor(cursor: string): Place {
  const match = /^m:(\d+)\.(\d+)$/.exec(Buffer.from(cursor, "base64url").toString("utf8"));
  if (match === null) {
    throw new SessionRefused(AiErrorCode.InvalidInput, "the cursor is not one this read gave");
  }
  return { depth: Number(match[1]), sequence: Number(match[2]) };
}

/** A session id, or a job id (its child session). Anything else: not found, in the words every missing session has. */
async function resolve(env: SessionEnv, target: string): Promise<{ readonly sessionId: string; readonly job: SessionJob | null }> {
  const job = await env.uow.jobs.get(target);
  if (job !== null && job.childSessionId !== null) {
    return { sessionId: job.childSessionId, job };
  }
  return { sessionId: target, job: null };
}

/** The newest job whose child session this is, else null (`listBySession` gives a session's jobs newest first). */
async function jobOfChild(env: SessionEnv, childId: string, parentId: string | null): Promise<SessionJob | null> {
  if (parentId === null) {
    return null;
  }
  return (await env.uow.jobs.listBySession(parentId)).find((one) => one.childSessionId === childId) ?? null;
}

async function resultOf(env: SessionEnv, job: SessionJob | null, last: SessionTurn | null, current: SessionTurn | null): Promise<string | null> {
  if ((current !== null && !sessionTurnStateTerminal(current.state)) || (job !== null && !aiJobStateTerminal(job.state))) {
    return null;
  }
  const resumed = job === null || (last !== null && last.endedAt !== null && job.finishedAt !== null && last.endedAt > job.finishedAt);
  if (!resumed && job !== null) {
    const notes = env.delegateLifecycle ? await env.delegateLifecycle.resultNotes(env.uow, job) : NO_DELEGATE_NOTES;
    return jobResultText({ ...jobRecordOf(job), ...notes });
  }
  if (last === null) {
    return null;
  }
  const rows = await env.uow.messages.ofTurns([last.id]);
  const said = [...rows].reverse().find((row) => row.message.role === AiRole.ASSISTANT);
  return said === undefined ? (last.errorMessage ?? last.state) : aiMessageText(said.message);
}

export async function readAgentSession(env: SessionEnv, input: ReadAgentSessionInput): Promise<AgentSessionView> {
  const detail = input.detail ?? AgentSessionDetail.Messages;
  const want = detail === AgentSessionDetail.Status ? 0 : (input.last ?? AGENT_SESSION_DEFAULT_LAST);
  if (detail !== AgentSessionDetail.Status && (!Number.isInteger(want) || want < 1 || want > AGENT_SESSION_MAX_LAST)) {
    throw new SessionRefused(AiErrorCode.InvalidInput, `last is a whole number from 1 to ${AGENT_SESSION_MAX_LAST}`);
  }
  const cursor = input.before === undefined || input.before === null ? null : decodeCursor(input.before);

  const found = await resolve(env, input.target);
  // the same check as the `session` tool's read: missing, hidden and foreign tenant are one refusal
  // every refusal names only what the caller typed: never the child session a job id maps to
  const refused = () => new SessionNotFound("session_not_found", `no session ${input.target}`);
  const session = await loadSession(env, found.sessionId, input.caller, { action: SessionAction.View }).catch((error: unknown) => {
    throw error instanceof SessionNotFound ? refused() : error;
  });
  if (session.tenant !== input.tenant) {
    throw refused();
  }

  const turns = session.activeTimelineId === null ? [] : [...(await env.uow.turns.onTimeline(session.activeTimelineId))].filter((turn) => turn.sessionId === session.id).sort((a, b) => a.depth - b.depth);
  const lastTurn = turns[turns.length - 1] ?? null;
  const currentTurn = await env.uow.turns.current(session.id);
  const job = found.job ?? (await jobOfChild(env, session.id, session.parentSessionId));

  // the tail: from the newest turn back, one turn at a time, until one visible message more than `want` is in hand.
  // `last` counts the messages that show a line (agentSessionLineOf); the rows between them (tool results, steps) ride along
  // so that, at `full`, a result still pairs with its call.
  let older = false;
  let window: (AgentSessionView["messages"][number] & { readonly createdAt: Date | null })[] = [];
  if (want > 0) {
    const collected: typeof window = [];
    let seen = 0;
    for (let index = turns.length - 1; index >= 0 && seen <= want; index -= 1) {
      const turn = turns[index] as SessionTurn;
      if (cursor !== null && turn.depth > cursor.depth) {
        continue;
      }
      const rows = [...(await env.uow.messages.ofTurns([turn.id]))].sort((a, b) => b.sequence - a.sequence);
      for (const row of rows) {
        if (cursor !== null && turn.depth === cursor.depth && row.sequence >= cursor.sequence) {
          continue;
        }
        collected.push({ position: positionOf({ depth: turn.depth, sequence: row.sequence }), cursor: encodeCursor({ depth: turn.depth, sequence: row.sequence }), role: String(row.message.role), message: row.message, createdAt: row.createdAt });
        seen += agentSessionLineOf(row.message, detail) === null ? 0 : 1;
      }
    }
    older = seen > want;
    // cut after the `want`-th visible message (newest first); none visible: nothing to show
    let shownCount = 0;
    let cut = 0;
    for (let i = 0; i < collected.length && shownCount < want; i += 1) {
      if (agentSessionLineOf((collected[i] as (typeof collected)[number]).message, detail) !== null) {
        shownCount += 1;
        cut = i + 1;
      }
    }
    window = collected.slice(0, cut).reverse();
  }
  // the oldest message that shows: rows before it (a result, a step) belong to the page before
  const oldest = window.find((row) => agentSessionLineOf(row.message, detail) !== null);
  const olderCursor = older && oldest !== undefined ? encodeCursor(placeOf(oldest.position)) : null;

  const stamps = [window[window.length - 1]?.createdAt, ...[lastTurn, currentTurn].flatMap((turn) => (turn === null ? [] : [turn.lastEventAt, turn.endedAt, turn.startedAt]))].filter((one): one is Date => one instanceof Date);
  const newest = stamps.length === 0 ? null : Math.max(...stamps.map((one) => one.getTime()));

  return {
    sessionId: session.id,
    jobId: job?.id ?? null,
    state: agentSessionStateOf({ currentTurn, lastTurn, job }),
    turns: turns.length,
    lastActivityAgeSeconds: newest === null ? null : Math.max(0, Math.floor((env.clock.now().getTime() - newest) / 1000)),
    messages: window.map(({ position, cursor, role, message }) => ({ position, cursor, role, message })),
    hasOlder: older,
    olderCursor,
    result: await resultOf(env, job, lastTurn, currentTurn),
  };
}

function placeOf(position: string): Place {
  const [depth, sequence] = position.split(".").map(Number);
  return { depth: depth as number, sequence: sequence as number };
}
