import type { FileIngestState, SessionFile, SessionFileBlob } from "../records";
import type { ClaimLease } from "./Embeddings";

export type IngestPatch = Partial<
  Pick<SessionFile, "ingestState" | "ingestAttempts" | "ingestError" | "ingestedAt" | "extractor" | "extractorVersion" | "unitCount" | "ingestClaimedBy" | "ingestClaimedUntil">
>;

export type IngestCounts = {
  readonly byState: Readonly<Record<FileIngestState, number>>;
  readonly byError: Readonly<Record<string, number>>;
};

export interface ISessionFiles {
  add(file: SessionFile): Promise<void>;

  get(id: string): Promise<SessionFile | null>;

  listBySession(sessionId: string, options?: { readonly includeDeleted?: boolean }): Promise<SessionFile[]>;

  countBySession(sessionId: string): Promise<number>;

  setMessage(id: string, messageId: string): Promise<void>;

  markDeleted(id: string, at: Date): Promise<void>;

  countRefs(tenant: string, sha256: string): Promise<number>;

  deleteForSession(sessionId: string): Promise<SessionFileBlob[]>;

  /** Lexicographic keyset paging; absent cursor starts the next discovery cycle. */
  unreferenced(limit: number, after?: SessionFileBlob): Promise<SessionFileBlob[]>;

  purgeByBlob(tenant: string, storeKey: string): Promise<number>;


  claimIngest(limit: number, maxAttempts: number, lease: ClaimLease): Promise<SessionFile[]>;

  lockIngest(ids: readonly string[]): Promise<SessionFile[]>;

  setIngest(id: string, patch: IngestPatch): Promise<void>;

  recordIngestFailure(id: string, error: string, maxAttempts: number): Promise<SessionFile | null>;

  releaseIngest(by: string): Promise<void>;

  ingestCounts(tenant: string): Promise<IngestCounts>;
}
