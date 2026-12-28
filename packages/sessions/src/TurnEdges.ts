import { summariesOf } from "@agent-harness/agent/records/Messages";
import { type AiMessage, AiRole, aiMessageText, aiMessageToolUses } from "@agent-harness/core/Authoring";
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

export function startsTurn(message: AiMessage): boolean {
  return message.role.sent && message.role !== AiRole.SYSTEM;
}

export async function enqueueEdge(uow: ISessionUnitOfWork, edge: SessionTurnEdge, model: string | null): Promise<void> {
  if (model === null) {
    return;
  }
  await uow.embeddingJobs.enqueue(
    newEmbeddingJob({ ownerKind: VectorOwnerKind.Edge, ownerId: edgeOwnerId(edge.turnId, edge.edge), tenant: edge.tenant, model }),
  );
}

export type EdgeTurn = { readonly turnId: string; readonly sessionId: string; readonly tenant: string };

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

export async function writeFirstEdge(uow: ISessionUnitOfWork, turn: EdgeTurn, first: EdgeMessage, model: string | null): Promise<number> {
  return await putEdges(uow, [{ turnId: turn.turnId, edge: TurnEdgeKind.First, sessionId: turn.sessionId, tenant: turn.tenant, ...first }], model);
}

export async function writeTurnEdges(uow: ISessionUnitOfWork, turn: EdgeTurn, model: string | null): Promise<number> {
  const ends = endsOfTurn(await uow.messages.ofTurns([turn.turnId]));
  if (ends === null) {
    return 0;
  }
  return await putEdges(uow, turnEdgesOf(turn, ends.first, ends.last), model);
}
