import type { PluginDataVectorMetric } from "@agent-harness/core";
import type { PluginRecord, PluginVectorRecord, PluginVectorStateRecord } from "../records";
import type { PluginDataCollectionKey, PluginDataKey } from "./PluginData";

export type PluginVectorCapabilities = {
  readonly exact: boolean;
  readonly approximate: boolean;
  readonly scanBounded: boolean;
  readonly maxDimension: number;
  readonly nativeIndex: boolean;
};

export type PluginVectorScope = { readonly scopeKind: string; readonly scopeId: string };

export type PluginVectorQuery = PluginDataCollectionKey & {
  readonly generation: number;
  readonly vector: readonly number[];
  readonly metric: PluginDataVectorMetric;
  readonly k: number;
  readonly scanLimit: number;
  readonly scopes?: readonly PluginVectorScope[];
};

export type PluginVectorHit = { readonly recordId: string; readonly scopeKind: string; readonly scopeId: string; readonly score: number };

export type PluginVectorNearest = { readonly hits: readonly PluginVectorHit[]; readonly scanned: number; readonly truncated: boolean };

export type PluginUnembedded = { readonly record: PluginRecord; readonly embeddedHash: string | null };

export interface IPluginVectorRepository {
  capabilities(): Promise<PluginVectorCapabilities>;

  getState(key: PluginDataCollectionKey): Promise<PluginVectorStateRecord | null>;

  putState(record: PluginVectorStateRecord): Promise<PluginVectorStateRecord>;

  put(vector: PluginVectorRecord): Promise<void>;

  deleteRecord(key: PluginDataKey, recordId: string): Promise<number>;

  deleteGeneration(key: PluginDataCollectionKey, generation: number): Promise<number>;

  countGeneration(key: PluginDataCollectionKey, generation: number): Promise<number>;

  nearest(query: PluginVectorQuery): Promise<PluginVectorNearest>;

  listUnembedded(key: PluginDataCollectionKey, options: { readonly model: string; readonly limit: number }): Promise<readonly PluginUnembedded[]>;

  markEmbedded(key: PluginDataKey, marks: readonly { readonly id: string; readonly hash: string }[], model: string, at: Date): Promise<void>;
}
