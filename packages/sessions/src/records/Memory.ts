import { newId } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";


export const MemoryOrigin = {
  Extracted: "extracted",
  Manual: "manual",
  Edited: "edited",
} as const;
export type MemoryOrigin = (typeof MemoryOrigin)[keyof typeof MemoryOrigin];

export type SessionMemory = {
  sessionId: string;
  timelineId: string;
  sourceTurnId: string;
  kind: string;
  statement: string;
  tenant: string;
  agentRef: string;
  sessionType: string;
  ownerId: string;
  teamRef: string | null;
  id: string;
  supersededBy: string | null;
  createdAt: Date | null;
  origin: MemoryOrigin;
  createdBy: string | null;
  clusterId: string | null;
  tags: readonly string[];
  externalKey: string | null;
  statementHash: string;
  embeddingModel: string | null;
};

export function newSessionMemory(
  init: Init<
    SessionMemory,
    "sessionId" | "timelineId" | "sourceTurnId" | "kind" | "statement" | "tenant" | "agentRef" | "sessionType" | "ownerId"
  >,
): SessionMemory {
  return {
    teamRef: null,
    id: newId(),
    supersededBy: null,
    createdAt: null,
    origin: MemoryOrigin.Extracted,
    createdBy: null,
    clusterId: null,
    tags: [],
    externalKey: null,
    statementHash: "",
    embeddingModel: null,
    ...init,
  };
}

export function sessionMemoryBare(memory: SessionMemory): SessionMemory {
  return { ...memory };
}

export const MemoryChangeAction = {
  Extracted: "extracted",
  Added: "added",
  Edited: "edited",
  Removed: "removed",
} as const;
export type MemoryChangeAction = (typeof MemoryChangeAction)[keyof typeof MemoryChangeAction];

export type SessionMemoryChange = {
  sessionId: string;
  tenant: string;
  action: MemoryChangeAction;
  memoryIds: string[];
  at: Date;
  sourceTurnId: string | null;
  oldStatement: string | null;
  newStatement: string | null;
  by: string | null;
  id: string;
  publishedAt: Date | null;
};

export function newSessionMemoryChange(
  init: Init<SessionMemoryChange, "sessionId" | "tenant" | "action" | "memoryIds" | "at">,
): SessionMemoryChange {
  return {
    sourceTurnId: null,
    oldStatement: null,
    newStatement: null,
    by: null,
    id: newId(),
    publishedAt: null,
    ...init,
  };
}

export type SessionMemoryTombstone = {
  tenant: string;
  agentRef: string;
  visibility: string;
  statementHash: string;
  ownerId: string | null;
  teamRef: string | null;
  createdBy: string | null;
  createdAt: Date | null;
  id: string;
};

export function newSessionMemoryTombstone(
  init: Init<SessionMemoryTombstone, "tenant" | "agentRef" | "visibility" | "statementHash">,
): SessionMemoryTombstone {
  return { ownerId: null, teamRef: null, createdBy: null, createdAt: null, id: newId(), ...init };
}
