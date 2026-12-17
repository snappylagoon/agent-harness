import type { PluginDataVectorMetric } from "@agent-harness/core";
import type { PluginRecord, PluginVectorRecord, PluginVectorStateRecord } from "../records";
import type { PluginDataCollectionKey, PluginDataKey } from "./PluginData";

/** What an adapter can do: the plan's capability flags (docs/PLUGIN_DATA.md). */
export type PluginVectorCapabilities = {
  /** The ranking is exact over what it reads. */
  readonly exact: boolean;
  /** The ranking may skip a nearer vector (an approximate index). */
  readonly approximate: boolean;
  /** A search reads at most `scanLimit` rows and says when it cut (`truncated`). */
  readonly scanBounded: boolean;
  /** The most dimensions one vector may have. */
  readonly maxDimension: number;
  /** The database has an index of its own for the ranking. */
  readonly nativeIndex: boolean;
};

export type PluginVectorScope = { readonly scopeKind: string; readonly scopeId: string };

export type PluginVectorQuery = PluginDataCollectionKey & {
  readonly generation: number;
  readonly vector: readonly number[];
  readonly metric: PluginDataVectorMetric;
  readonly k: number;
  /** The most vectors ranked (brute force: the newest ones). */
  readonly scanLimit: number;
  /** Only these scopes; none given: every scope of the collection. */
  readonly scopes?: readonly PluginVectorScope[];
};

/** A higher score is nearer for every metric (l2 and dot give the negated distance). One hit per record: its best chunk. */
export type PluginVectorHit = { readonly recordId: string; readonly scopeKind: string; readonly scopeId: string; readonly score: number };

export type PluginVectorNearest = { readonly hits: readonly PluginVectorHit[]; readonly scanned: number; readonly truncated: boolean };

/** A live record the vectors of a model do not cover (or no longer match), with the hash its last embedding was made from. */
export type PluginUnembedded = { readonly record: PluginRecord; readonly embeddedHash: string | null };

/** `IPluginVectorRepository` (`uow.pluginVectors`): the vectors of plugin collections and their lifecycle row. Reads and writes carry the whole key. */
export interface IPluginVectorRepository {
  capabilities(): Promise<PluginVectorCapabilities>;

  getState(key: PluginDataCollectionKey): Promise<PluginVectorStateRecord | null>;

  /** Insert the state row, or replace the one with the same key. */
  putState(record: PluginVectorStateRecord): Promise<PluginVectorStateRecord>;

  /** Insert the vector, or replace the one with the same key. A length other than `dimensions` raises `AiErrorCode.VectorDimensionMismatch`. */
  put(vector: PluginVectorRecord): Promise<void>;

  /** Every vector of one record, in every generation: how many rows went. */
  deleteRecord(key: PluginDataKey, recordId: string): Promise<number>;

  /** Every vector of one generation of a collection (after a swap, the old one): how many rows went. */
  deleteGeneration(key: PluginDataCollectionKey, generation: number): Promise<number>;

  countGeneration(key: PluginDataCollectionKey, generation: number): Promise<number>;

  nearest(query: PluginVectorQuery): Promise<PluginVectorNearest>;

  /** Live records never embedded, embedded with another model, or changed since they were embedded: the work queue, oldest change first. */
  listUnembedded(key: PluginDataCollectionKey, options: { readonly model: string; readonly limit: number }): Promise<readonly PluginUnembedded[]>;

  /** Record that these records were embedded (the hash of the source text each time) with `model` at `at`. */
  markEmbedded(key: PluginDataKey, marks: readonly { readonly id: string; readonly hash: string }[], model: string, at: Date): Promise<void>;
}
