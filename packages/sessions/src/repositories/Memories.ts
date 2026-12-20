import type { MemoryBoundary } from "../MemoryBoundary";
import type { ClaimLease } from "./Embeddings";
import type { MemoryAudience, MemoryHit, MemoryQuery } from "../MemoryQuery";
import type {
  MemoryVisibility,
  SessionMemory,
  SessionMemoryChange,
  SessionMemoryTombstone,
} from "../records";

export type MemoryPageCursor = readonly [Date, string];

export type MemorySearchPage = {
  readonly hits: readonly MemoryHit[];
  readonly truncated: boolean;
};

export type Neighbours = {
  readonly near: readonly (readonly [SessionMemory, number])[];
  readonly scanned: number;
  readonly truncated: boolean;
};

export interface ISessionMemoryRepository {
  add(memory: SessionMemory): Promise<void>;

  get(memoryId: string, options?: { readonly lock?: boolean }): Promise<SessionMemory | null>;

  save(memory: SessionMemory): Promise<void>;

  setTags(memoryId: string, tags: readonly string[]): Promise<void>;

  setKind(memoryId: string, kind: string): Promise<void>;

  carrying(tenant: string, name: string): Promise<readonly SessionMemory[]>;

  labelCounts(tenant: string): Promise<ReadonlyMap<string, number>>;

  setCluster(memoryId: string, clusterId: string | null): Promise<void>;

  setSupersededBy(memoryId: string, supersededBy: string | null, expected: string | null): Promise<number>;

  remove(memoryId: string): Promise<void>;

  active(sessionId: string): Promise<readonly SessionMemory[]>;

  ofSession(sessionId: string): Promise<readonly SessionMemory[]>;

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

  claimUnembedded(limit: number, maxAttempts: number, model: string, lease: ClaimLease): Promise<readonly SessionMemory[]>;

  setEmbeddingModel(memoryIds: readonly string[], model: string): Promise<void>;

  claimUnresolved(limit: number, tenant?: string | null): Promise<readonly SessionMemory[]>;

  lockBoundary(key: string): Promise<void>;

  neighbours(
    boundary: MemoryBoundary,
    vector: readonly number[],
    model: string,
    limit: number,
    exclude: string,
    scanLimit: number,
  ): Promise<Neighbours>;

  sameStatement(boundary: MemoryBoundary, statement: string, exclude: string): Promise<readonly SessionMemory[]>;

  clusterMembers(clusterIds: readonly string[]): Promise<readonly SessionMemory[]>;

  ofCluster(boundary: MemoryBoundary, clusterId: string): Promise<readonly SessionMemory[]>;

  unresolvedCopies(boundary: MemoryBoundary, statements: readonly string[]): Promise<readonly SessionMemory[]>;

  lockEach(memoryIds: readonly string[]): Promise<readonly SessionMemory[]>;

  supersededByAny(memoryIds: readonly string[]): Promise<readonly SessionMemory[]>;

  tombstoned(boundary: MemoryBoundary, hashes: readonly string[]): Promise<ReadonlySet<string>>;

  addTombstone(tombstone: SessionMemoryTombstone): Promise<void>;

  clearTombstones(boundary: MemoryBoundary, statementHash: string): Promise<number>;

  fillTeam(sessionIds: readonly string[], teamRef: string): Promise<number>;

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

  embeddingStatus(tenant: string, maxAttempts?: number): Promise<readonly [number, number, Readonly<Record<string, number>>]>;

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

  byExternalKey(sessionId: string, key: string): Promise<SessionMemory | null>;

  requeue(model: string, tenant?: string | null): Promise<number>;

  addChange(change: SessionMemoryChange): Promise<void>;

  changesOf(sessionId: string): Promise<readonly SessionMemoryChange[]>;

  forgetStatements(sessionId: string, memoryIds: readonly string[]): Promise<void>;
}
