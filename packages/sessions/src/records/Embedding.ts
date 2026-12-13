import type { Init } from "./Init";

/**
 * What search over a session is built on: a turn's end messages, the vectors of anything that is embedded, and the queue
 * that embeds it. Written about the record, never the record: a message document stays the only copy of its content.
 *
 * - `SessionTurnEdge`: a pointer to the first or the last message of a turn (`messageId`, never a copy of its text). A turn
 *   of one message has one row (`first`).
 * - `SessionVector`: one vector of one owner (a turn edge, a turn summary, a memory fact or a file unit). An owner has many (a part, a
 *   chunk of it). Each records its own model and size, and a query compares only vectors of the same model and size. The
 *   owner's visibility, supersession and boundary are never copied here: a query joins the owner and the session.
 * - `EmbeddingJob`: an owner waiting to be embedded, how many times it was tried, and whether it was given up on.
 */

/** The most an embedder tries one owner; a host's own limit may only be lower. */
export const EMBEDDING_MAX_ATTEMPTS = 5;

/** The attempts an owner gets under the host's `maxAttempts`: that, and never more than `EMBEDDING_MAX_ATTEMPTS`. */
export function embeddingAttemptLimit(maxAttempts: number): number {
  return Math.min(maxAttempts, EMBEDDING_MAX_ATTEMPTS);
}

/**
 * Whether an owner with `attempts` tries is given up on under `maxAttempts`: the one rule claiming, the status, the requeue and
 * the recording of an attempt all apply, so a limit lowered later gives up the jobs it already passed, in every one of them.
 */
export function embeddingGivenUp(attempts: number, maxAttempts: number): boolean {
  return attempts >= embeddingAttemptLimit(maxAttempts);
}

export const TurnEdgeKind = {
  /** The turn's first message: the user's request. */
  First: "first",
  /** The turn's last message: the final assistant answer, or the last user message when the turn never answered. */
  Last: "last",
} as const;
export type TurnEdgeKind = (typeof TurnEdgeKind)[keyof typeof TurnEdgeKind];

export type SessionTurnEdge = {
  turnId: string;
  edge: TurnEdgeKind;
  sessionId: string;
  tenant: string;
  /** The message's role (`AiRole`). */
  role: string;
  /** The message the edge points at (`session_messages (turn_id, id)`). */
  messageId: string;
};

export function newSessionTurnEdge(
  init: Init<SessionTurnEdge, "turnId" | "edge" | "sessionId" | "tenant" | "role" | "messageId">,
): SessionTurnEdge {
  return { ...init };
}

/** What `turnEdgesOf` is given about one end of a turn. */
export type EdgeMessage = { readonly role: string; readonly messageId: string };

/** The edges of a turn: one row when the first and the last message are the same message, two otherwise. */
export function turnEdgesOf(
  turn: { readonly turnId: string; readonly sessionId: string; readonly tenant: string },
  first: EdgeMessage,
  last: EdgeMessage,
): SessionTurnEdge[] {
  const edges = [newSessionTurnEdge({ ...turn, edge: TurnEdgeKind.First, role: first.role, messageId: first.messageId })];
  if (last.messageId !== first.messageId) {
    edges.push(newSessionTurnEdge({ ...turn, edge: TurnEdgeKind.Last, role: last.role, messageId: last.messageId }));
  }
  return edges;
}

export const VectorOwnerKind = {
  Edge: "edge",
  TurnSummary: "turn_summary",
  MemoryFact: "memory_fact",
  /** A text unit of an extracted file (`SessionFileUnit`): the owner id is the unit's id. */
  FileUnit: "file_unit",
} as const;
export type VectorOwnerKind = (typeof VectorOwnerKind)[keyof typeof VectorOwnerKind];

/** The owner id of an edge's vectors: the edge has no id of its own, its key is the turn and which end. */
export function edgeOwnerId(turnId: string, edge: TurnEdgeKind): string {
  return `${turnId}:${edge}`;
}

export const VectorModality = {
  Text: "text",
  Image: "image",
} as const;
export type VectorModality = (typeof VectorModality)[keyof typeof VectorModality];

export type SessionVector = {
  ownerKind: VectorOwnerKind;
  ownerId: string;
  tenant: string;
  sessionId: string;
  /** Which part of the owner's message (0 for a fact or a summary). */
  partIndex: number;
  /** Which chunk of the part (0 when it is not split). */
  chunkIndex: number;
  modality: VectorModality;
  /** The model address that made it. */
  model: string;
  /** `vector.length`, stored so a scan can filter on it. */
  dimensions: number;
  vector: readonly number[];
  embeddedAt: Date | null;
};

export function newSessionVector(
  init: Omit<Init<SessionVector, "ownerKind" | "ownerId" | "tenant" | "sessionId" | "model" | "vector">, "dimensions">,
): SessionVector {
  return {
    partIndex: 0,
    chunkIndex: 0,
    modality: VectorModality.Text,
    embeddedAt: null,
    ...init,
    dimensions: init.vector.length,
  };
}

export const EmbeddingJobState = {
  /** Waiting, or tried and failed with attempts left. */
  Pending: "pending",
  /** Embedded. */
  Done: "done",
  /** Tried the most it may be: queued again only by a requeue. */
  GivenUp: "given_up",
} as const;
export type EmbeddingJobState = (typeof EmbeddingJobState)[keyof typeof EmbeddingJobState];

export type EmbeddingJob = {
  ownerKind: VectorOwnerKind;
  ownerId: string;
  tenant: string;
  /** The model the owner is to be embedded with. */
  model: string;
  attempts: number;
  lastError: string | null;
  state: EmbeddingJobState;
  enqueuedAt: Date | null;
};

export function newEmbeddingJob(init: Init<EmbeddingJob, "ownerKind" | "ownerId" | "tenant" | "model">): EmbeddingJob {
  return { attempts: 0, lastError: null, state: EmbeddingJobState.Pending, enqueuedAt: null, ...init };
}
