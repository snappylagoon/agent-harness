import type { Visibility } from "../Access";
import type { MemoryBoundary } from "../MemoryBoundary";
import type { SessionVector, VectorOwnerKind } from "../records";
import type { HistoryCandidates } from "./Search";

/**
 * The candidates a nearest-vector search may rank: a set the DATABASE has already allowed. The index never widens it and never
 * decides visibility; a tenant is always given, and a vector of another tenant, or of a session the caller may not see, is never
 * a candidate (the set is a join on the session, in the query, not a filter applied to what the index read).
 */
export type VectorWithin =
  | {
      /** The vectors of session history (turn edges, turn summaries) the caller's visibility reaches. */
      readonly kind: "history";
      readonly tenant: string;
      readonly ownerKind: VectorOwnerKind;
      readonly visible?: Visibility | null;
      readonly sessionId?: string | null;
      /** Only the owners a history scan with these filters reaches (in the SQL, so the bound is spent on candidates only). */
      readonly candidates?: HistoryCandidates | null;
    }
  | {
      /** The vectors of the active, clustered facts of one memory boundary, never `exclude`. */
      readonly kind: "memory";
      readonly boundary: MemoryBoundary;
      readonly exclude: string;
    };

/** What `IVectorIndex.nearest` is asked. Only vectors of `model` and of the query's size are compared. */
export type NearestQuery = {
  readonly vector: readonly number[];
  readonly model: string;
  /** At most this many owners come back, nearest first. */
  readonly k: number;
  /** The most vectors (rows) the candidate set may spend on this query, newest embedded first; `truncated` says when it cut. */
  readonly scanLimit: number;
  readonly within: VectorWithin;
};

/** An owner as near as its best vector. */
export type NearestHit = { readonly ownerKind: VectorOwnerKind; readonly ownerId: string; readonly score: number };

export type Nearest = {
  /** Nearest first (cosine, ties by owner id), at most `k`. */
  readonly hits: readonly NearestHit[];
  /** The owners compared. */
  readonly scanned: number;
  /** True: the candidate set holds more vectors than `scanLimit`; the oldest were not compared. */
  readonly truncated: boolean;
};

/**
 * `IVectorIndex` (`uow.vectorIndex`): how vectors are ranked. The default is brute force over the `session_vectors` BLOB column
 * (exact cosine in code over the newest `scanLimit` candidates). Another implementation (an exact SQL function, pgvector, an
 * in-process index) must keep the same contract (docs/MEMORY.md, "Vector index"):
 *
 * - Visibility and tenant stay a database join: `within` says which rows are candidates, the index only ranks them.
 * - `put` and `remove` run in the caller's unit of work, so the index never shows a vector the transaction rolled back.
 * - `nearest` is exact for what it compares, and says `truncated` when the candidate set was larger than `scanLimit`.
 */
export interface IVectorIndex {
  /** Add the vector, replacing one of the same owner, model, part and chunk. */
  put(vector: SessionVector): Promise<void>;

  /** Remove every vector of the owner. How many. */
  remove(ownerKind: VectorOwnerKind, ownerId: string): Promise<number>;

  /** The owners whose vectors are nearest to the query, among the candidates `within` allows. */
  nearest(query: NearestQuery): Promise<Nearest>;
}
