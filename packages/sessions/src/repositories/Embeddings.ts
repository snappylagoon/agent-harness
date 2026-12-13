import type { Visibility } from "../Access";
import type { HistoryCandidates } from "./Search";
import type { EmbeddingJob, EmbeddingJobState, SessionTurnEdge, SessionVector, VectorOwnerKind } from "../records";

/**
 * An embedder's claim on the owners it embeds: `by` holds them from `at` until `until` (a lease: an embedder that dies lets go
 * of them by the clock). An owner whose claim is live is skipped by another embedder's claim, so one owner is embedded once.
 */
export type ClaimLease = { readonly by: string; readonly at: Date; readonly until: Date };

/**
 * `ISessionTurnEdgeRepository`: pointers to the first and the last message of a turn. A row holds no text: the message
 * document stays the only copy of its content.
 */
export interface ISessionTurnEdgeRepository {
  /** Write the edge. A turn's edge written twice is an error (the key is the turn and which end). */
  add(edge: SessionTurnEdge): Promise<void>;

  /**
   * Write the edge, replacing the turn's edge of the same end when it points at another message (the old one's vectors and
   * jobs go with it, they are of another text). True when a row was written or changed; false when the same edge was
   * already there, so a second write of it is nothing.
   */
  put(edge: SessionTurnEdge): Promise<boolean>;

  /** The turn's edges, `first` before `last` (one row for a turn of one message). */
  ofTurn(turnId: string): Promise<readonly SessionTurnEdge[]>;

  /**
   * The edges of the session's turns, oldest turn first, `first` before `last`. `visible`, when given, is joined to the
   * session in the query (tenant, owner ids, labels), never applied after reading.
   */
  ofSession(sessionId: string, visible?: Visibility | null): Promise<readonly SessionTurnEdge[]>;

  /** Remove the turn's edges, with their vectors and jobs. How many edges. */
  removeOfTurn(turnId: string): Promise<number>;
}

/** What `ISessionVectorRepository.scan` reads: one tenant's vectors of one kind, of one model and size. */
export type VectorScan = {
  readonly tenant: string;
  readonly ownerKind: VectorOwnerKind;
  readonly model: string;
  readonly dimensions: number;
  /** The most vectors read, newest embedded first: a search reads rows, it does not index them. */
  readonly limit: number;
  /** Only the vectors of sessions this visibility reaches (a join on the session). */
  readonly visible?: Visibility | null;
  readonly sessionId?: string | null;
  /**
   * Only the vectors of owners a history scan with these filters reaches (turn edges and turn summaries; ignored for facts),
   * in the SQL: the same session types, labels, time range, timeline, edge and exclusions as the candidate scan, so a filtered
   * search never ranks a vector of a turn it filtered out, and the bound is spent on candidates only.
   */
  readonly candidates?: HistoryCandidates | null;
};

/**
 * `ISessionVectorRepository`: the vectors of anything embedded. Visibility, supersession and boundary are the owner's and the
 * session's: a query joins them, they are never copied onto a vector.
 */
export interface ISessionVectorRepository {
  /** Write the vector; one of the same owner, model, part and chunk is replaced. */
  write(vector: SessionVector): Promise<void>;

  /** The owner's vectors, by part and chunk. */
  ofOwner(ownerKind: VectorOwnerKind, ownerId: string): Promise<readonly SessionVector[]>;

  /** The vectors of these owners made by `model` (any model when null). */
  ofOwners(ownerKind: VectorOwnerKind, ownerIds: readonly string[], model?: string | null): Promise<readonly SessionVector[]>;

  /** Which of these owners have at least one vector. */
  ownersWithVectors(ownerKind: VectorOwnerKind, ownerIds: readonly string[]): Promise<ReadonlySet<string>>;

  /** Copy the owner's vectors to another owner (an edit of a fact that kept its words). How many. */
  copyOwner(ownerKind: VectorOwnerKind, fromOwnerId: string, toOwnerId: string, sessionId: string): Promise<number>;

  /** Remove the owner's vectors. How many. */
  deleteOfOwner(ownerKind: VectorOwnerKind, ownerId: string): Promise<number>;

  /** Remove the owner's vectors that another model made (the owner was embedded again after a model change). How many. */
  deleteOfOwnerExcept(ownerKind: VectorOwnerKind, ownerId: string, model: string): Promise<number>;

  /** The tenant's owners of the kind that have a vector, counted by the model that made it (an owner of two models counts for both). */
  modelCounts(tenant: string, ownerKind: VectorOwnerKind): Promise<Readonly<Record<string, number>>>;

  /** Compare only what one model made at one size: the scan reads that and no more than `limit` rows. */
  scan(query: VectorScan): Promise<readonly SessionVector[]>;
}

/**
 * `IEmbeddingJobRepository`: the queue that embeds owners. One row per owner: how many times it was tried, the last error,
 * and whether it was given up on. A job is a row of its own so that retry and give-up are tracked per owner.
 */
export interface IEmbeddingJobRepository {
  /**
   * Queue the owner for `model`. A job already pending for that model is left as it is (its attempts count); any other
   * (another model, or done, or given up) is queued again with no attempts.
   */
  enqueue(job: EmbeddingJob): Promise<void>;

  get(ownerKind: VectorOwnerKind, ownerId: string): Promise<EmbeddingJob | null>;

  /**
   * The oldest pending jobs of the kind that have been tried fewer than `maxAttempts` times, at most `limit`. A pending job
   * already tried that often (the limit was lowered since) is given up on first (`embeddingGivenUp`), so none stays pending forever. Where the
   * store can lock (PostgreSQL) they are locked for the caller's unit and skipped by another's (`SKIP LOCKED`); on the
   * SQLite family the one writer makes it a plain read. A job whose claim is live (held by another embedder) is skipped; the ones
   * returned are claimed for `lease`, in the same unit, so the caller ends the unit and keeps them.
   */
  claim(ownerKind: VectorOwnerKind, limit: number, maxAttempts: number, lease: ClaimLease): Promise<readonly EmbeddingJob[]>;

  /** Let go of every claim `by` holds (the embedder's pass is over): what is claimed and not released is retaken when its lease ends. */
  releaseClaims(by: string): Promise<void>;

  /**
   * These jobs read again under their row locks, in owner id order, skipping one another unit holds (PostgreSQL; SQLite: a plain
   * read): the ones that still exist. What a write of an owner's vectors checks first, in its short unit: a job that is gone (its
   * owner was removed or replaced) or changed (queued again) means the owner it was claimed for is not the one in the store now.
   */
  lockJobs(ownerKind: VectorOwnerKind, ownerIds: readonly string[]): Promise<readonly EmbeddingJob[]>;

  /**
   * One failed try: attempts + 1 (a job is made if the owner had none), the error kept, and given up on when the attempts
   * reach `min(maxAttempts, EMBEDDING_MAX_ATTEMPTS)`. The job as it is now.
   */
  recordAttempt(
    ownerKind: VectorOwnerKind,
    ownerId: string,
    tenant: string,
    model: string,
    error: string | null,
    maxAttempts: number,
  ): Promise<EmbeddingJob>;

  /**
   * The owner is embedded: state `done`, attempts kept. `note` (what was skipped, and why) is kept as the job's last error
   * when given, and cleared when null: a skip is a record, not a failure.
   */
  markDone(ownerKind: VectorOwnerKind, ownerId: string, note?: string | null): Promise<void>;

  /** Stop trying the owner: state `given_up`, the error kept. */
  giveUp(ownerKind: VectorOwnerKind, ownerId: string, error: string | null): Promise<void>;

  /**
   * Queue again the jobs of a kind (every kind when null; one tenant's when given) that were made for another model or
   * given up on: `model`, no attempts, no error, pending. How many.
   */
  requeue(
    model: string,
    options?: {
      readonly tenant?: string | null;
      readonly ownerKind?: VectorOwnerKind | null;
      /** The host's limit (`EMBEDDING_MAX_ATTEMPTS` when left out): a pending job past it is given up, so it is queued again too. */
      readonly maxAttempts?: number;
    },
  ): Promise<number>;

  /** The tenant's jobs by state. */
  statusCounts(tenant: string, ownerKind?: VectorOwnerKind | null, maxAttempts?: number): Promise<Readonly<Record<EmbeddingJobState, number>>>;

  /** Remove the owner's job. */
  remove(ownerKind: VectorOwnerKind, ownerId: string): Promise<void>;

  /** What the embedder needs of these turn summaries (their ids are the owner ids): their text, tenant and session. */
  summarySources(summaryIds: readonly string[]): Promise<readonly SummarySource[]>;

  /**
   * What the embedder needs of these file units (their ids are the owner ids): the unit's label and its text (`content` is the label, a
   * line break and the text, so a search for "slide 3" or "Budget" finds the unit by its name too), its tenant and session. A unit that is
   * gone, or whose file was deleted, is not returned.
   */
  fileUnitSources(unitIds: readonly string[]): Promise<readonly SummarySource[]>;
}

/** A turn summary or a file unit as an embedding owner: its content, and whose it is. */
export type SummarySource = {
  readonly id: string;
  readonly tenant: string;
  readonly sessionId: string;
  readonly content: string;
};
