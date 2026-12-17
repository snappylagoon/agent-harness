import {
  AiErrorCode,
  PluginDataVectorEventKind as E,
  PluginDataVectorState as S,
  servingGeneration,
  transitionVector,
  vectorSpecChanged,
} from "@agent-harness/core";
import type { PluginDataVectorEvent, PluginDataVectorLifecycle, PluginDataVectorMetric, PluginDataVectorSpec } from "@agent-harness/core";
import { newPluginVector, newPluginVectorState } from "@agent-harness/sessions";
import type { PluginRecord, PluginVectorCapabilities, PluginVectorStateRecord } from "@agent-harness/sessions";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { PluginDataCollectionKey, PluginDataKey } from "@agent-harness/sessions/repositories/PluginData";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";

import { rrf, textScore, wordsOf } from "./Hybrid";
import type { PluginScope } from "./PluginCollection";

/** What the vectors of a collection are made with: the manifest's `vector` block (the model and dimension make a generation). */
export type VectorSpec = PluginDataVectorSpec;

/** Embeds texts with the model of the collection: one vector per text, or null for a text that failed. Never raises on the model. */
export interface TextEmbedder {
  readonly maxAttempts: number;
  readonly batch: number;
  embed(texts: readonly string[]): Promise<readonly (readonly number[] | null)[]>;
}

export const VectorQueryMode = { Vector: "vector", Text: "text", Hybrid: "hybrid" } as const;
export type VectorQueryMode = (typeof VectorQueryMode)[keyof typeof VectorQueryMode];

export type VectorQuery = {
  readonly mode: VectorQueryMode;
  /** The query vector (mode `vector`, or the vector half of `hybrid`); left out, `text` is embedded. */
  readonly vector?: readonly number[];
  readonly text?: string;
  readonly k: number;
  /** In order of rising priority: on the same id the LATER scope wins (the same rule as `list`). */
  readonly scopes: readonly PluginScope[];
};

export type VectorHit = { readonly id: string; readonly scope: PluginScope; readonly score: number };

/** What a search says about itself: `truncated` and `scanned` of a bounded scan, the generation that answered and the lifecycle state. */
export type VectorResult = {
  readonly hits: readonly VectorHit[];
  readonly truncated: boolean;
  readonly scanned: number;
  readonly generation: number | null;
  readonly state: S;
};

export type VectorStatus = {
  readonly state: S;
  readonly activeGeneration: number | null;
  readonly buildingGeneration: number | null;
  readonly model: string;
  readonly dimension: number;
  readonly metric: PluginDataVectorMetric;
  readonly reason: string | null;
};

/** The vectors of one collection. `uow` (where given) is the caller's unit: the call joins it, and the caller commits. */
export interface VectorPort {
  ensure(spec: VectorSpec): Promise<VectorStatus>;
  upsert(recordId: string, scope: PluginScope, input: readonly number[] | string, uow?: ISessionUnitOfWork): Promise<void>;
  delete(recordId: string, scope: PluginScope, uow?: ISessionUnitOfWork): Promise<void>;
  query(query: VectorQuery): Promise<VectorResult>;
  migrate(spec: VectorSpec): Promise<VectorStatus>;
  capability(): Promise<PluginVectorCapabilities>;
}

export type VectorPortDeps = {
  readonly plugin: string;
  readonly collection: string;
  /** The manifest's `vector.from`: the field the text of a record is read from. */
  readonly from: string;
  readonly open: () => Promise<ISessionUnitOfWork>;
  readonly tenant: () => string;
  /** The embedder of the collection's model; null: none is set (a text cannot be embedded). */
  readonly embedder: () => TextEmbedder | null;
};

/** The most vectors one brute-force search ranks (the newest ones); a search that cut says `truncated`. */
export const VECTOR_SCAN_LIMIT = 5000;
/** The most rows the minimal text path reads per scope. */
export const TEXT_SCAN_LIMIT = 2000;

const invalid = (message: string, detail: Readonly<Record<string, unknown>> = {}): SessionConflict => new SessionConflict(AiErrorCode.InvalidInput, message, detail);

/** The lifecycle a state row stands for. */
export function vectorLifecycleOf(record: PluginVectorStateRecord): PluginDataVectorLifecycle {
  const active = record.activeGeneration;
  const building = record.buildingGeneration;
  switch (record.state) {
    case S.Backfilling:
      return { state: S.Backfilling, generation: building ?? 1 };
    case S.Ready:
      return { state: S.Ready, generation: active ?? 1 };
    case S.Migrating:
      return { state: S.Migrating, serving_generation: active ?? 0, building_generation: building ?? 1 };
    case S.Failed:
      return { state: S.Failed, reason: record.reason ?? "", serving_generation: active, failed_generation: building ?? 0 };
    default:
      return { state: S.Empty };
  }
}

/** The generation fields of a lifecycle. */
function generationsOf(l: PluginDataVectorLifecycle): { activeGeneration: number | null; buildingGeneration: number | null; reason: string | null } {
  switch (l.state) {
    case S.Empty:
      return { activeGeneration: null, buildingGeneration: null, reason: null };
    case S.Backfilling:
      return { activeGeneration: null, buildingGeneration: l.generation, reason: null };
    case S.Ready:
      return { activeGeneration: l.generation, buildingGeneration: null, reason: null };
    case S.Migrating:
      return { activeGeneration: l.serving_generation, buildingGeneration: l.building_generation, reason: null };
    case S.Failed:
      return { activeGeneration: l.serving_generation, buildingGeneration: l.failed_generation, reason: l.reason };
    default: {
      const never: never = l;
      return never;
    }
  }
}

const statusOf = (r: PluginVectorStateRecord): VectorStatus => ({
  state: r.state,
  activeGeneration: r.activeGeneration,
  buildingGeneration: r.buildingGeneration,
  model: r.model,
  dimension: r.dimension,
  metric: r.metric,
  reason: r.reason,
});

/** The name a record is queued under: the model AND the dimension (a new dimension of the same model needs new vectors). */
export const queueModelOf = (spec: Pick<VectorSpec, "model" | "dimension">): string => `${spec.model}@${spec.dimension}`;

const scopeKey = (scope: PluginScope, id: string): string => `${scope.kind}\u0000${scope.id}\u0000${id}`;

/** The text of a record: its `from` field as a string (other values as JSON); null when absent. */
export function sourceTextOf(record: PluginRecord, from: string): string | null {
  const value = record.data[from];
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** `VectorPort` over `uow.pluginVectors`, for one collection of one plugin. */
export class PluginVectorPort implements VectorPort {
  constructor(private readonly deps: VectorPortDeps) {}

  private get key(): PluginDataCollectionKey {
    return { tenant: this.deps.tenant(), plugin: this.deps.plugin, collection: this.deps.collection };
  }

  private async unit<T>(uow: ISessionUnitOfWork | undefined, work: (uow: ISessionUnitOfWork) => Promise<T>): Promise<T> {
    if (uow !== undefined) {
      return await work(uow);
    }
    const own = await this.deps.open();
    try {
      const result = await work(own);
      await own.commit();
      return result;
    } catch (error) {
      await own.rollback();
      throw error;
    } finally {
      await own[Symbol.asyncDispose]();
    }
  }

  private async save(uow: ISessionUnitOfWork, base: PluginVectorStateRecord, lifecycle: PluginDataVectorLifecycle, spec: VectorSpec): Promise<PluginVectorStateRecord> {
    return await uow.pluginVectors.putState({ ...base, ...generationsOf(lifecycle), state: lifecycle.state, model: spec.model, dimension: spec.dimension, metric: spec.metric });
  }

  /**
   * Reads or creates the state row. A first call starts the backfill of generation 1. A changed model or dimension makes the next
   * generation (`ModelChanged`): the old one keeps serving, a half-built one that nothing serves is dropped.
   */
  async ensure(spec: VectorSpec): Promise<VectorStatus> {
    return await this.unit(undefined, async (uow) => {
      const stored = await uow.pluginVectors.getState(this.key);
      const base = stored ?? newPluginVectorState({ ...this.key, model: spec.model, dimension: spec.dimension, metric: spec.metric });
      let lifecycle = vectorLifecycleOf(base);
      if (stored === null || lifecycle.state === S.Empty) {
        lifecycle = transitionVector(lifecycle, { kind: E.BackfillStarted, generation: 1 }).state;
      } else if (vectorSpecChanged(base, spec)) {
        const known = Math.max(base.activeGeneration ?? 0, base.buildingGeneration ?? 0);
        lifecycle = transitionVector(lifecycle, { kind: E.ModelChanged, generation: known + 1 }).state;
        const dropped = base.buildingGeneration;
        if (dropped !== null) {
          await uow.pluginVectors.deleteGeneration(this.key, dropped);
        }
      } else if (base.metric === spec.metric) {
        return statusOf(base);
      }
      return statusOf(await this.save(uow, base, lifecycle, spec));
    });
  }

  async migrate(spec: VectorSpec): Promise<VectorStatus> {
    return await this.ensure(spec);
  }

  async status(uow?: ISessionUnitOfWork): Promise<VectorStatus | null> {
    return await this.unit(uow, async (u) => {
      const stored = await u.pluginVectors.getState(this.key);
      return stored === null ? null : statusOf(stored);
    });
  }

  async capability(): Promise<PluginVectorCapabilities> {
    return await this.unit(undefined, async (uow) => await uow.pluginVectors.capabilities());
  }

  /** Applies a lifecycle event to the stored state; a stale or illegal one changes nothing. */
  async apply(event: PluginDataVectorEvent, uow?: ISessionUnitOfWork): Promise<VectorStatus | null> {
    return await this.unit(uow, async (u) => {
      const stored = await u.pluginVectors.getState(this.key);
      if (stored === null) {
        return null;
      }
      const next = transitionVector(vectorLifecycleOf(stored), event);
      return next.applied ? statusOf(await this.save(u, stored, next.state, stored)) : statusOf(stored);
    });
  }

  /**
   * The backfill is done when no live record is left in the queue: a build that was Backfilling is Ready; a Migrating one swaps in ONE
   * unit (the active generation and the state together). The old generation's vectors go in a unit of their own, never in the swap.
   */
  async finish(): Promise<"pending" | "ready"> {
    let retired: number | null = null;
    const status = await this.unit(undefined, async (uow) => {
      const stored = await uow.pluginVectors.getState(this.key);
      if (stored === null || (stored.state !== S.Backfilling && stored.state !== S.Migrating)) {
        return stored === null ? null : statusOf(stored);
      }
      const left = await uow.pluginVectors.listUnembedded(this.key, { model: queueModelOf(stored), limit: 1 });
      if (left.length > 0) {
        return statusOf(stored);
      }
      const building = stored.buildingGeneration as number;
      const event: PluginDataVectorEvent = stored.state === S.Backfilling ? { kind: E.BackfillCompleted, generation: building } : { kind: E.SwapDone, generation: building };
      const next = transitionVector(vectorLifecycleOf(stored), event);
      if (next.applied && stored.state === S.Migrating) {
        retired = stored.activeGeneration;
      }
      return statusOf(next.applied ? await this.save(uow, stored, next.state, stored) : stored);
    });
    if (retired !== null) {
      await this.unit(undefined, async (uow) => await uow.pluginVectors.deleteGeneration(this.key, retired as number));
    }
    return status?.state === S.Ready ? "ready" : "pending";
  }

  async fail(generation: number, reason: string): Promise<void> {
    await this.apply({ kind: E.Failed, generation, reason });
  }

  async retry(): Promise<void> {
    await this.apply({ kind: E.Retry });
  }

  /** Every vector of the collection goes with its data (`purge`), and the state starts over. */
  async purge(uow: ISessionUnitOfWork): Promise<void> {
    const stored = await uow.pluginVectors.getState(this.key);
    if (stored === null) {
      return;
    }
    for (let generation = 1; generation <= Math.max(stored.activeGeneration ?? 0, stored.buildingGeneration ?? 0); generation += 1) {
      await uow.pluginVectors.deleteGeneration(this.key, generation);
    }
    await uow.pluginVectors.putState({ ...stored, state: S.Empty, activeGeneration: null, buildingGeneration: null, reason: null });
  }

  async upsert(recordId: string, scope: PluginScope, input: readonly number[] | string, uow?: ISessionUnitOfWork): Promise<void> {
    const vector = typeof input === "string" ? await this.embedOne(input) : input;
    await this.unit(uow, async (u) => {
      const state = await u.pluginVectors.getState(this.key);
      const generation = state === null ? null : (state.buildingGeneration ?? state.activeGeneration);
      if (state === null || generation === null) {
        throw invalid("the collection has no vector state: call ensure first");
      }
      await this.write(u, state, generation, recordId, scope, vector);
    });
  }

  /** One vector into `generation`. A length other than the declared dimension raises `vector_dimension_mismatch`; nothing is cut or padded. */
  async write(uow: ISessionUnitOfWork, state: PluginVectorStateRecord, generation: number, recordId: string, scope: PluginScope, vector: readonly number[]): Promise<void> {
    await uow.pluginVectors.put(
      newPluginVector({
        ...this.key,
        scopeKind: scope.kind,
        scopeId: scope.id,
        recordId,
        model: state.model,
        generation,
        vector,
        dimensions: state.dimension,
      }),
    );
  }

  async delete(recordId: string, scope: PluginScope, uow?: ISessionUnitOfWork): Promise<void> {
    await this.unit(uow, async (u) => {
      const key: PluginDataKey = { ...this.key, scopeKind: scope.kind, scopeId: scope.id };
      await u.pluginVectors.deleteRecord(key, recordId);
    });
  }

  private async embedOne(text: string): Promise<readonly number[]> {
    const embedder = this.deps.embedder();
    if (embedder === null) {
      throw invalid("no embedding model is set: pass a vector, or mount the embedding seam");
    }
    const [vector] = await embedder.embed([text]);
    if (vector === null || vector === undefined) {
      throw invalid("the embedding model gave no vector for the text");
    }
    return vector;
  }

  async query(query: VectorQuery): Promise<VectorResult> {
    if (query.scopes.length === 0) {
      throw invalid("name at least one scope");
    }
    const k = Math.max(1, Math.floor(query.k));
    const wantVector = query.mode !== VectorQueryMode.Text;
    const wantText = query.mode !== VectorQueryMode.Vector;
    if (wantText && (query.text === undefined || query.text === "")) {
      throw invalid(`mode ${query.mode} needs a text`);
    }
    if (query.mode === VectorQueryMode.Vector && query.vector === undefined && query.text === undefined) {
      throw invalid("mode vector needs a vector or a text");
    }
    const vector = wantVector ? (query.vector ?? (await this.embedOne(query.text as string))) : undefined;
    return await this.unit(undefined, async (uow) => {
      const state = await uow.pluginVectors.getState(this.key);
      const generation = state === null ? null : servingGeneration(vectorLifecycleOf(state));
      const lists: VectorHit[][] = [];
      let truncated = false;
      let scanned = 0;
      if (vector !== undefined && state !== null && generation !== null) {
        const found = await uow.pluginVectors.nearest({
          ...this.key,
          generation,
          vector,
          metric: state.metric,
          k: k * query.scopes.length,
          scanLimit: VECTOR_SCAN_LIMIT,
          scopes: query.scopes.map((s) => ({ scopeKind: s.kind, scopeId: s.id })),
        });
        truncated = found.truncated;
        scanned = found.scanned;
        lists.push(found.hits.map((h) => ({ id: h.recordId, scope: { kind: h.scopeKind, id: h.scopeId }, score: h.score })));
      }
      if (wantText) {
        lists.push(await this.textHits(uow, query.text as string, query.scopes, k * query.scopes.length));
      }
      const hits = shadow(query.scopes, query.mode === VectorQueryMode.Hybrid ? fuse(lists) : (lists[0] ?? [])).slice(0, k);
      return { hits, truncated, scanned, generation, state: state?.state ?? S.Empty };
    });
  }

  /** The minimal text path: the live rows read in order (at most `TEXT_SCAN_LIMIT` per scope), ranked by how many query words the `from` field holds. */
  private async textHits(uow: ISessionUnitOfWork, text: string, scopes: readonly PluginScope[], limit: number): Promise<VectorHit[]> {
    const words = wordsOf(text);
    const out: VectorHit[] = [];
    for (const scope of scopes) {
      const key: PluginDataKey = { ...this.key, scopeKind: scope.kind, scopeId: scope.id };
      let after: string | undefined;
      let read = 0;
      while (read < TEXT_SCAN_LIMIT) {
        const page = await uow.pluginData.list(key, { limit: 200, ...(after === undefined ? {} : { afterId: after }) });
        for (const row of page) {
          const score = textScore(words, sourceTextOf(row, this.deps.from) ?? "");
          if (score > 0) {
            out.push({ id: row.id, scope, score });
          }
        }
        read += page.length;
        if (page.length < 200) {
          break;
        }
        after = page[page.length - 1]?.id;
      }
    }
    return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, limit);
  }
}

/** Reciprocal rank fusion of the lists of hits; the score of a fused hit is its fused rank value. */
function fuse(lists: readonly (readonly VectorHit[])[]): VectorHit[] {
  const byKey = new Map<string, VectorHit>();
  for (const list of lists) {
    for (const hit of list) {
      byKey.set(scopeKey(hit.scope, hit.id), hit);
    }
  }
  const order = rrf(lists.map((list) => list.map((h) => scopeKey(h.scope, h.id))));
  return order.map((id, rank) => ({ ...(byKey.get(id) as VectorHit), score: 1 / (61 + rank) }));
}

/** On the same id the later scope wins: a hit of an earlier scope whose id a later scope holds a hit for is dropped. */
function shadow(scopes: readonly PluginScope[], hits: readonly VectorHit[]): VectorHit[] {
  const priority = (hit: VectorHit): number => scopes.findIndex((s) => s.kind === hit.scope.kind && s.id === hit.scope.id);
  const best = new Map<string, number>();
  for (const hit of hits) {
    best.set(hit.id, Math.max(best.get(hit.id) ?? -1, priority(hit)));
  }
  return hits.filter((hit) => best.get(hit.id) === priority(hit));
}
