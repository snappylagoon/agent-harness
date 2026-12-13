import { summariesOf } from "@agent-harness/agent/records/Messages";
import { type AiMessage, AiRole, aiMessageText, aiMessageToolUses } from "@agent-harness/core/Messages";
import {
  type EdgeMessage,
  type SessionMessage,
  type SessionTurnEdge,
  TurnEdgeKind,
  VectorOwnerKind,
  edgeOwnerId,
  newEmbeddingJob,
  turnEdgesOf,
} from "./records";
import type { ISessionUnitOfWork } from "./repositories";

/**
 * A turn's edges: pointers to its first and its last message, written by the journal (the first when the turn starts, the
 * last when it ends). A row holds the message's role and id, never its text.
 *
 * - **First:** the turn's first message a model is told (the user's request; a continuation that starts with a delivered tool
 *   result has that).
 * - **Last:** the final assistant answer: the last assistant message that has text and asks for no tool. A turn that never
 *   answered (canceled, failed, exhausted) ends at its last user message. A step record is never an edge, and neither is the
 *   message a summary stands on (it is the compaction's, not what was said). One message is both ends: one row, `first`.
 *
 * Writing is idempotent: a turn is read and its edges put, and an edge already pointing at that message is left as it is, so
 * a turn whose last message was written after a resume has its last edge moved at its end, and nothing else is touched.
 */

/** The message a model is told, that someone said: not a step record, not the system prompt, not a summary's message. */
function said(messages: readonly SessionMessage[]): SessionMessage[] {
  const summaries = new Set(summariesOf(messages.map((stored) => stored.message)).keys());
  return messages
    .filter((stored) => stored.message.role.sent && stored.message.role !== AiRole.SYSTEM && !summaries.has(stored.id))
    .sort((a, b) => a.sequence - b.sequence);
}

function answers(message: AiMessage): boolean {
  return message.role === AiRole.ASSISTANT && aiMessageText(message).trim() !== "" && aiMessageToolUses(message).length === 0;
}

function pointer(stored: SessionMessage): EdgeMessage {
  return { role: stored.message.role.value, messageId: stored.id };
}

/** The first and the last message of a turn, from its stored messages; null for both when nothing in it was said. */
export function endsOfTurn(messages: readonly SessionMessage[]): { readonly first: EdgeMessage; readonly last: EdgeMessage } | null {
  const spoken = said(messages);
  const first = spoken[0];
  if (first === undefined) {
    return null;
  }
  const answer = [...spoken].reverse().find((stored) => answers(stored.message));
  const asked = [...spoken].reverse().find((stored) => stored.message.role === AiRole.USER);
  return { first: pointer(first), last: pointer(answer ?? asked ?? first) };
}

/** Whether `message` is a first edge candidate: what a model is told, said by someone. */
export function startsTurn(message: AiMessage): boolean {
  return message.role.sent && message.role !== AiRole.SYSTEM;
}

/** Queue an edge for embedding with `model`; nothing without one. */
export async function enqueueEdge(uow: ISessionUnitOfWork, edge: SessionTurnEdge, model: string | null): Promise<void> {
  if (model === null) {
    return;
  }
  await uow.embeddingJobs.enqueue(
    newEmbeddingJob({ ownerKind: VectorOwnerKind.Edge, ownerId: edgeOwnerId(edge.turnId, edge.edge), tenant: edge.tenant, model }),
  );
}

/** What a write of edges needs to know of the turn. */
export type EdgeTurn = { readonly turnId: string; readonly sessionId: string; readonly tenant: string };

/** Put the edges, and queue the ones that changed. How many were written or changed. */
async function putEdges(uow: ISessionUnitOfWork, edges: readonly SessionTurnEdge[], model: string | null): Promise<number> {
  let changed = 0;
  for (const edge of edges) {
    if (await uow.edges.put(edge)) {
      changed += 1;
      await enqueueEdge(uow, edge, model);
    }
  }
  return changed;
}

/** The first edge of a turn, from the message that starts it. */
export async function writeFirstEdge(uow: ISessionUnitOfWork, turn: EdgeTurn, first: EdgeMessage, model: string | null): Promise<number> {
  return await putEdges(uow, [{ turnId: turn.turnId, edge: TurnEdgeKind.First, sessionId: turn.sessionId, tenant: turn.tenant, ...first }], model);
}

/**
 * Both edges of a turn, from what it stores now. How many rows were written or changed; 0 when the turn has nothing said in
 * it, or the edges already point where they should. The caller commits.
 */
export async function writeTurnEdges(uow: ISessionUnitOfWork, turn: EdgeTurn, model: string | null): Promise<number> {
  const ends = endsOfTurn(await uow.messages.ofTurns([turn.turnId]));
  if (ends === null) {
    return 0;
  }
  return await putEdges(uow, turnEdgesOf(turn, ends.first, ends.last), model);
}
