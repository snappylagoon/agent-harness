import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";

/**
 * What the session learned. Written about the record, never the record.
 *
 * A fact carries the scope of the session it came from (`tenant`, `agentRef`, `sessionType`, `ownerId`, and `teamRef`
 * when the session has one, copied when it is written; a session never changes them but a team backfill), so a search
 * across sessions filters it without a join. Its vector (one, of its statement) is a row of `session_vectors`, written
 * later by an embedder and never inside a turn, and its tries are in `embedding_jobs`. A fact says how it came to be (`origin`) and who wrote it by hand (`createdBy`).
 *
 * `SessionMemoryChange` is what happened to the session's facts, one row per change, written in the unit that made it.
 * It names the facts by id only (a removed fact is gone) and keeps an edit's two statements; a removal blanks the
 * statements of the changes that name what it removed.
 *
 * `SessionMemoryTombstone` is a fact removed everywhere in its sharing boundary, kept as a hash of its normalised
 * statement and the boundary's key, never its text: extraction and resolution do not keep that statement again there.
 */

export const MemoryOrigin = {
  /** The session graph found it in a turn. */
  Extracted: "extracted",
  /** A caller added it. */
  Manual: "manual",
  /** A caller's edit: it supersedes the fact it replaced. */
  Edited: "edited",
} as const;
export type MemoryOrigin = (typeof MemoryOrigin)[keyof typeof MemoryOrigin];

/** A fact learned in the session. Read session-wide: `timelineId` is provenance, not a filter. */
export type SessionMemory = {
  sessionId: string;
  timelineId: string;
  sourceTurnId: string;
  /** Any name; the session graph's `memory.kinds` is what a fact may be. */
  kind: string;
  statement: string;
  /**
   * The session's scope, copied when the fact is written: the boundary and the filters of a search across sessions.
   * Always written: a fact with no tenant is refused at write (`add`), since facts are tenant-scoped everywhere.
   */
  tenant: string;
  agentRef: string;
  sessionType: string;
  ownerId: string;
  /**
   * The session's team (`Session.teamRef`), copied with the scope: a scope's `teamRefs` and the boundary read it. null:
   * the session has none (or the fact predates teams); only an unscoped search finds it.
   */
  teamRef: string | null;
  id: string;
  supersededBy: string | null;
  createdAt: Date | null;
  origin: MemoryOrigin;
  /** The caller who added or edited it; null for an extracted fact. */
  createdBy: string | null;
  /**
   * The fact's cluster (deduplication.md, layer 2): the facts of one sharing boundary that say the same, linked by the
   * embedder's resolution, each kept in its own session. null until resolved; a cluster has no row of its own.
   */
  clusterId: string | null;
  /**
   * What a search filters on (`core/MemoryTags`): normalised, sorted, at most `MAX_TAGS`. A coding turn's facts carry
   * `repo:owner/name` for each repository of its workspace; a model proposes topic tags, a person edits them.
   */
  tags: readonly string[];
  /**
   * The client's key for a fact it imported (`import_session_memories`): unique per session, so an import asked again
   * is the same fact; null for every other fact.
   */
  externalKey: string | null;
  /**
   * The SHA-256 of the statement's `normalStatement` (what a tombstone keeps too), set by the store when the fact is written: an
   * indexed lookup finds the facts that say the same, whatever the size of the boundary.
   */
  statementHash: string;
  /**
   * The model that made the fact's vector, set when the embedder writes it (null: none yet). A fact whose model is not the host's
   * current one is embedded again, whatever a requeue saw when it ran.
   */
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

/** A copy of the fact, what a reader is given (a vector is never part of it). A new, unattached value: changing it changes no row. */
export function sessionMemoryBare(memory: SessionMemory): SessionMemory {
  return { ...memory };
}

export const MemoryChangeAction = {
  /** A turn's graph found facts: by no one. */
  Extracted: "extracted",
  /** A caller added one. */
  Added: "added",
  /** A caller's edit superseded one: `memoryIds` is the new fact, then the one it replaced. */
  Edited: "edited",
  /** A caller removed facts: the one asked for, then the history removed with it. */
  Removed: "removed",
} as const;
export type MemoryChangeAction = (typeof MemoryChangeAction)[keyof typeof MemoryChangeAction];

/**
 * One change to a session's facts, and who made it. Not a turn event: a person changes a fact outside any turn, so it
 * carries the session and the turn the facts came from (`sourceTurnId`, lineage), never a turn's `seq`.
 */
export type SessionMemoryChange = {
  sessionId: string;
  tenant: string;
  action: MemoryChangeAction;
  /** The facts it is about, as text ids: a removed one is not there to point at. */
  memoryIds: string[];
  at: Date;
  /** The turn the (first) fact came from. */
  sourceTurnId: string | null;
  /** An edit's: what the fact said. */
  oldStatement: string | null;
  /** An edit's: what it says now. */
  newStatement: string | null;
  /** The caller who made it; null for an extraction. */
  by: string | null;
  id: string;
  /** When a host put it on its stream (the session-service's tenant stream). */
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

/**
 * A statement removed everywhere in one sharing boundary (deduplication.md, layer 4): extraction does not keep it again
 * there, and resolution removes an extracted copy that slipped past. Its boundary's key (`tenant`, `agentRef`,
 * `visibility`, and `ownerId` for `owner`) and a hash of its normalised statement; never the statement. A person's add
 * or edit of the statement in the boundary clears it.
 */
export type SessionMemoryTombstone = {
  tenant: string;
  agentRef: string;
  /** `owner` or `tenant`: the boundary's. */
  visibility: string;
  /** Column `session_memory_tombstones.statement_hash`: SHA-256 of `normalStatement`, hex. */
  statementHash: string;
  /** `owner` boundaries only. */
  ownerId: string | null;
  /** The boundary's team; null (written before teams) holds in every team of its agent, a team's only in that team. */
  teamRef: string | null;
  /** The caller who removed it everywhere. */
  createdBy: string | null;
  createdAt: Date | null;
  id: string;
};

export function newSessionMemoryTombstone(
  init: Init<SessionMemoryTombstone, "tenant" | "agentRef" | "visibility" | "statementHash">,
): SessionMemoryTombstone {
  return { ownerId: null, teamRef: null, createdBy: null, createdAt: null, id: newId(), ...init };
}
