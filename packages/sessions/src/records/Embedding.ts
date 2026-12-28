import { z } from "zod";

import type { Init } from "./Init";


export const EMBEDDING_MAX_ATTEMPTS = 5;

export const MemoryEmbeddingSchema = z
  .strictObject({
    model: z.string().min(1),
    dimensions: z.number().int().positive().optional(),
    batch: z.number().int().min(1).max(256).default(32),
    maxAttempts: z.number().int().min(1).max(EMBEDDING_MAX_ATTEMPTS).default(3),
  })
  .readonly();
export type MemoryEmbedding = z.infer<typeof MemoryEmbeddingSchema>;

export function embeddingAttemptLimit(maxAttempts: number): number {
  return Math.min(maxAttempts, EMBEDDING_MAX_ATTEMPTS);
}

export function embeddingGivenUp(attempts: number, maxAttempts: number): boolean {
  return attempts >= embeddingAttemptLimit(maxAttempts);
}

export const TurnEdgeKind = {
  First: "first",
  Last: "last",
} as const;
export type TurnEdgeKind = (typeof TurnEdgeKind)[keyof typeof TurnEdgeKind];

export type SessionTurnEdge = {
  turnId: string;
  edge: TurnEdgeKind;
  sessionId: string;
  tenant: string;
  role: string;
  messageId: string;
};

export function newSessionTurnEdge(
  init: Init<SessionTurnEdge, "turnId" | "edge" | "sessionId" | "tenant" | "role" | "messageId">,
): SessionTurnEdge {
  return { ...init };
}

export type EdgeMessage = { readonly role: string; readonly messageId: string };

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
  FileUnit: "file_unit",
} as const;
export type VectorOwnerKind = (typeof VectorOwnerKind)[keyof typeof VectorOwnerKind];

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
  partIndex: number;
  chunkIndex: number;
  modality: VectorModality;
  model: string;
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
  Pending: "pending",
  Done: "done",
  GivenUp: "given_up",
} as const;
export type EmbeddingJobState = (typeof EmbeddingJobState)[keyof typeof EmbeddingJobState];

export type EmbeddingJob = {
  ownerKind: VectorOwnerKind;
  ownerId: string;
  tenant: string;
  model: string;
  attempts: number;
  lastError: string | null;
  state: EmbeddingJobState;
  enqueuedAt: Date | null;
};

export function newEmbeddingJob(init: Init<EmbeddingJob, "ownerKind" | "ownerId" | "tenant" | "model">): EmbeddingJob {
  return { attempts: 0, lastError: null, state: EmbeddingJobState.Pending, enqueuedAt: null, ...init };
}
