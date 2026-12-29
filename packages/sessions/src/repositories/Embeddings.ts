import type { Visibility } from "../Access";
import type { HistoryCandidates } from "./Search";
import type { EmbeddingJob, EmbeddingJobState, SessionTurnEdge, SessionVector, VectorOwnerKind } from "../records";

export type ClaimLease = { readonly by: string; readonly at: Date; readonly until: Date };

export interface ISessionTurnEdgeRepository {
  add(edge: SessionTurnEdge): Promise<void>;

  put(edge: SessionTurnEdge): Promise<boolean>;

  ofTurn(turnId: string): Promise<readonly SessionTurnEdge[]>;

  ofSession(sessionId: string, visible?: Visibility | null): Promise<readonly SessionTurnEdge[]>;

  removeOfTurn(turnId: string): Promise<number>;
}

export type VectorScan = {
  readonly tenant: string;
  readonly ownerKind: VectorOwnerKind;
  readonly model: string;
  readonly dimensions: number;
  readonly limit: number;
  readonly visible?: Visibility | null;
  readonly sessionId?: string | null;
  readonly candidates?: HistoryCandidates | null;
};

export interface ISessionVectorRepository {
  write(vector: SessionVector): Promise<void>;

  ofOwner(ownerKind: VectorOwnerKind, ownerId: string): Promise<readonly SessionVector[]>;

  ofOwners(ownerKind: VectorOwnerKind, ownerIds: readonly string[], model?: string | null): Promise<readonly SessionVector[]>;

  ownersWithVectors(ownerKind: VectorOwnerKind, ownerIds: readonly string[]): Promise<ReadonlySet<string>>;

  copyOwner(ownerKind: VectorOwnerKind, fromOwnerId: string, toOwnerId: string, sessionId: string): Promise<number>;

  deleteOfOwner(ownerKind: VectorOwnerKind, ownerId: string): Promise<number>;

  deleteOfOwnerExcept(ownerKind: VectorOwnerKind, ownerId: string, model: string): Promise<number>;

  modelCounts(tenant: string, ownerKind: VectorOwnerKind): Promise<Readonly<Record<string, number>>>;

  scan(query: VectorScan): Promise<readonly SessionVector[]>;
}

export interface IEmbeddingJobRepository {
  enqueue(job: EmbeddingJob): Promise<void>;

  get(ownerKind: VectorOwnerKind, ownerId: string): Promise<EmbeddingJob | null>;

  claim(ownerKind: VectorOwnerKind, limit: number, maxAttempts: number, lease: ClaimLease): Promise<readonly EmbeddingJob[]>;

  releaseClaims(by: string): Promise<void>;

  lockJobs(ownerKind: VectorOwnerKind, ownerIds: readonly string[]): Promise<readonly EmbeddingJob[]>;

  recordAttempt(
    ownerKind: VectorOwnerKind,
    ownerId: string,
    tenant: string,
    model: string,
    error: string | null,
    maxAttempts: number,
  ): Promise<EmbeddingJob>;

  markDone(ownerKind: VectorOwnerKind, ownerId: string, note?: string | null): Promise<void>;

  giveUp(ownerKind: VectorOwnerKind, ownerId: string, error: string | null): Promise<void>;

  requeue(
    model: string,
    options?: {
      readonly tenant?: string | null;
      readonly ownerKind?: VectorOwnerKind | null;
      readonly maxAttempts?: number;
    },
  ): Promise<number>;

  statusCounts(tenant: string, ownerKind?: VectorOwnerKind | null, maxAttempts?: number): Promise<Readonly<Record<EmbeddingJobState, number>>>;

  remove(ownerKind: VectorOwnerKind, ownerId: string): Promise<void>;

  summarySources(summaryIds: readonly string[]): Promise<readonly SummarySource[]>;

  fileUnitSources(unitIds: readonly string[]): Promise<readonly SummarySource[]>;
}

export type SummarySource = {
  readonly id: string;
  /** The turn a turn summary summarises; null for a file unit. */
  readonly turnId: string | null;
  readonly tenant: string;
  readonly sessionId: string;
  readonly content: string;
};
