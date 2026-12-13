import type { MemoryBoundary } from "../MemoryBoundary";
import type { ClaimLease } from "./Embeddings";
import type { MemoryAudience, MemoryHit, MemoryQuery } from "../MemoryQuery";
import type {
  MemoryVisibility,
  SessionMemory,
  SessionMemoryChange,
  SessionMemoryTombstone,
} from "../records";

/** A `(createdAt, id)` already read: where the next page starts, strictly after. */
export type MemoryPageCursor = readonly [Date, string];

/** What `search` found: the hits, and whether the scan stopped at its bound (`MAX_SCAN`) with more facts in reach than it read. */
export type MemorySearchPage = {
  readonly hits: readonly MemoryHit[];
  /** True: the scope reached more than `MAX_SCAN` facts, and the oldest were not ranked. */
  readonly truncated: boolean;
};

/** What `neighbours` found: the nearest facts, and whether the scan stopped at its bound before reading every embedded fact of the boundary. */
export type Neighbours = {
  /** Nearest first, with the cosine. */
  readonly near: readonly (readonly [SessionMemory, number])[];
  /** The embedded facts looked at (at most `scanLimit`). */
  readonly scanned: number;
  /** True: the boundary holds more embedded facts than `scanLimit`; the oldest were not compared. */
  readonly truncated: boolean;
};

/** `ISessionMemoryRepository`: what the session learned. Read session-wide: a fact's timeline is where it came from. */
export interface ISessionMemoryRepository {
  add(memory: SessionMemory): Promise<void>;

  /**
   * The fact, or null. `lock: true` reads it again from the database, whatever was loaded before, and holds its row until
   * the unit of work ends: what an edit decides on is what it supersedes.
   */
  get(memoryId: string, options?: { readonly lock?: boolean }): Promise<SessionMemory | null>;

  /**
   * Write every column of a fact this unit holds under its row lock (`get(id, { lock: true })`). Never for a row read without
   * one: a concurrent change to a column this caller did not mean to change would be overwritten with its stale copy. Those
   * use the targeted writes below.
   */
  save(memory: SessionMemory): Promise<void>;

  /** Write only the fact's `tags`: nothing else of the row is touched. */
  setTags(memoryId: string, tags: readonly string[]): Promise<void>;

  /** Write only the fact's `kind`: nothing else of the row is touched. */
  setKind(memoryId: string, kind: string): Promise<void>;

  /** Every fact of the tenant (superseded ones too) that carries the label `name` as its kind or as a tag, oldest first. */
  carrying(tenant: string, name: string): Promise<readonly SessionMemory[]>;

  /** How many standing facts of the tenant carry each name, as kind or as tag (a fact counts once for a name). */
  labelCounts(tenant: string): Promise<ReadonlyMap<string, number>>;

  /** Write only the fact's `clusterId`: nothing else of the row is touched. */
  setCluster(memoryId: string, clusterId: string | null): Promise<void>;

  /**
   * Write only `supersededBy`, and only while it still is `expected` (a version check): how many rows it changed, 0 when
   * another unit changed it first, or the fact is gone. The loser leaves what the winner decided.
   */
  setSupersededBy(memoryId: string, supersededBy: string | null, expected: string | null): Promise<number>;

  /** Remove the fact, with its vectors and its job. */
  remove(memoryId: string): Promise<void>;

  /** The facts nobody superseded, oldest first. */
  active(sessionId: string): Promise<readonly SessionMemory[]>;

  /** Every fact, superseded ones too, oldest first. */
  ofSession(sessionId: string): Promise<readonly SessionMemory[]>;

  /**
   * The tenant's facts that `query` matches, best first (newest first with no text), at most `query.limit`.
   *
   * Only facts of a type in `visibleTypes` are looked at: `tenant` ones always, `owner` ones when `audience` is their
   * owner or privileged; a type that is not there (or is `session`) is never found. `queryVector` (made by `model`) adds
   * the semantic channel, compared only with facts embedded by the same model, at the same size. Hits carry no vector. `ownSessionId`'s
   * facts are found whatever their type's visibility and the scope (a turn's own recall).
   *
   * Refuses `bad_pattern` (a regex the database rejects) and `search_timeout` (past `timeoutSeconds`), leaving the
   * caller's transaction as it was.
   */
  search(
    tenant: string,
    query: MemoryQuery,
    audience: MemoryAudience,
    visibleTypes: ReadonlyMap<string, MemoryVisibility>,
    queryVector: readonly number[] | null,
    model: string | null,
    timeoutSeconds: number,
    ownSessionId?: string | null,
  ): Promise<MemorySearchPage>;

  /**
   * An embedder's batch, oldest first, at most `limit`: the facts with no vector (no row of `session_vectors`), and the
   * active facts with a vector and no cluster (to resolve), whose job has been tried fewer than `maxAttempts` times (a
   * fact with no job has been tried never). A fact whose vector another model made (`embeddingModel` is not `model`) is
   * to embed again. Where the store can lock (Postgres) the facts are locked for the caller's unit and skipped by another's;
   * a fact whose claim is live (`lease`, held by another embedder) is skipped, and the ones returned are claimed for `lease`.
   */
  claimUnembedded(limit: number, maxAttempts: number, model: string, lease: ClaimLease): Promise<readonly SessionMemory[]>;

  /** Record the model that made these facts' vectors (a targeted write, for facts the caller holds under their row locks). */
  setEmbeddingModel(memoryIds: readonly string[], model: string): Promise<void>;

  /**
   * The active facts with no cluster, oldest first, at most `limit` (one tenant's when given): what resolving without an
   * embedder takes, whatever their vectors. Locked and skipped as `claimUnembedded`'s are.
   */
  claimUnresolved(limit: number, tenant?: string | null): Promise<readonly SessionMemory[]>;

  /**
   * Hold `key` (a `MemoryBoundary` lock key) until the caller's unit ends: another unit asking for it waits, and then
   * sees what this one wrote. A no-op where there is one writer.
   */
  lockBoundary(key: string): Promise<void>;

  /**
   * The nearest `limit` of the active facts of `boundary` that have a cluster and a vector of `model` and of `vector`'s size,
   * with their cosine; never `exclude`. Vectors of another model or size are not compared. **Bounded**: only the newest
   * `scanLimit` embedded facts of the boundary are compared (the recency index serves them), and `truncated` says when
   * there were more.
   */
  neighbours(
    boundary: MemoryBoundary,
    vector: readonly number[],
    model: string,
    limit: number,
    exclude: string,
    scanLimit: number,
  ): Promise<Neighbours>;

  /**
   * The active facts of `boundary` that have a cluster and say `statement` (`normalStatement`), oldest first; never
   * `exclude`. Exact whatever the boundary's size: by the indexed hash of the normal statement, not a scan.
   */
  sameStatement(boundary: MemoryBoundary, statement: string, exclude: string): Promise<readonly SessionMemory[]>;

  /** The active facts of these clusters, oldest first. */
  clusterMembers(clusterIds: readonly string[]): Promise<readonly SessionMemory[]>;

  /**
   * Every fact of the cluster inside `boundary`, superseded ones too, oldest first: what a removal everywhere takes. A
   * member outside it (a type whose visibility narrowed since it was linked) is never returned.
   */
  ofCluster(boundary: MemoryBoundary, clusterId: string): Promise<readonly SessionMemory[]>;

  /**
   * The active facts of `boundary` with no cluster yet that say one of `statements` (`normalStatement`), oldest first:
   * copies the embedder has not resolved into the cluster.
   */
  unresolvedCopies(boundary: MemoryBoundary, statements: readonly string[]): Promise<readonly SessionMemory[]>;

  /**
   * These facts read again under their row locks, in id order, skipping one another unit holds (an embedder's claim)
   * where the store can lock: the caller compares what it got with what it asked for.
   */
  lockEach(memoryIds: readonly string[]): Promise<readonly SessionMemory[]>;

  /** The facts whose `supersededBy` is one of these, oldest first. */
  supersededByAny(memoryIds: readonly string[]): Promise<readonly SessionMemory[]>;

  /**
   * Which of these statement hashes a tombstone of `boundary` (its tenant, agent, visibility and owner, and its team or
   * no team) holds.
   */
  tombstoned(boundary: MemoryBoundary, hashes: readonly string[]): Promise<ReadonlySet<string>>;

  addTombstone(tombstone: SessionMemoryTombstone): Promise<void>;

  /** Remove `boundary`'s tombstones of this hash: its own team's only, never a no-team one. How many. */
  clearTombstones(boundary: MemoryBoundary, statementHash: string): Promise<number>;

  /**
   * Set `teamRef` on the facts of these sessions that have none, in one statement. How many were set. The caller has
   * checked the sessions are its tenant's.
   */
  fillTeam(sessionIds: readonly string[], teamRef: string): Promise<number>;

  /**
   * The tenant's tombstones, oldest first, after `after` (a `(createdAt, id)` already read), narrowed by what is given
   * (`limit`: 100).
   */
  tombstones(
    tenant: string,
    options?: {
      readonly agentRef?: string | null;
      readonly visibility?: string | null;
      readonly teamRef?: string | null;
      readonly after?: MemoryPageCursor | null;
      readonly limit?: number;
    },
  ): Promise<readonly SessionMemoryTombstone[]>;

  getTombstone(tombstoneId: string): Promise<SessionMemoryTombstone | null>;

  removeTombstone(tombstoneId: string): Promise<void>;

  /**
   * The tenant's facts by their vector, as `[waiting for one (attempts left), given up on, made by model]`: a fact has a
   * vector when `session_vectors` holds one of it, and its tries are its `embedding_jobs` row's.
   */
  embeddingStatus(tenant: string, maxAttempts?: number): Promise<readonly [number, number, Readonly<Record<string, number>>]>;

  /**
   * Every fact of the tenant (superseded ones too), oldest first, after `after` (a `(createdAt, id)` already read),
   * narrowed by what is given: an export's page (`limit`: 100).
   */
  page(
    tenant: string,
    options?: {
      readonly sessionId?: string | null;
      readonly agentRef?: string | null;
      readonly ownerId?: string | null;
      readonly after?: MemoryPageCursor | null;
      readonly limit?: number;
    },
  ): Promise<readonly SessionMemory[]>;

  /** The fact an import gave this key in this session, if one did. */
  byExternalKey(sessionId: string, key: string): Promise<SessionMemory | null>;

  /**
   * Queue again every fact embedded by a model other than `model` (by its vector or by its `embeddingModel`; its vector and its job dropped), and every fact with no
   * vector that was tried (its job dropped), with its attempts back to none: what a change of model needs. Of one tenant,
   * when given. How many facts.
   */
  requeue(model: string, tenant?: string | null): Promise<number>;

  /** Record what happened to the session's facts, in the unit that made it happen. */
  addChange(change: SessionMemoryChange): Promise<void>;

  /** The session's changes, oldest first. */
  changesOf(sessionId: string): Promise<readonly SessionMemoryChange[]>;

  /**
   * Blank the statements the session's changes keep (an edit's) when they name any of these facts: what a removal asks
   * for, so a removed fact's text is not kept in its history.
   */
  forgetStatements(sessionId: string, memoryIds: readonly string[]): Promise<void>;
}
