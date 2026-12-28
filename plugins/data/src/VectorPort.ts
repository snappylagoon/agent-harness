import { AiErrorCode } from "@agent-harness/plugin-sdk";
import type {
  PluginDataVectorState as S,
  PluginDataVectorEvent,
  PluginDataVectorLifecycle,
  PluginDataVectorMetric,
  PluginDataVectorSpec,
  PluginRecord,
  PluginVectorCapabilities,
  PluginVectorStateRecord,
  PluginDataKey,
  ISessionUnitOfWork,
  PluginDataCollectionKey,
  SessionConflict,
} from "@agent-harness/plugin-sdk";
import { dataBindings } from "./HostBindings";
import { rrf, textScore, wordsOf } from "./Hybrid";
import type { PluginScope } from "./PluginCollection";

export type VectorSpec = PluginDataVectorSpec;

export interface TextEmbedder {
  readonly maxAttempts: number;
  readonly batch: number;
  embed(texts: readonly string[]): Promise<readonly (readonly number[] | null)[]>;
}

export const VectorQueryMode = { Vector: "vector", Text: "text", Hybrid: "hybrid" } as const;
export type VectorQueryMode = (typeof VectorQueryMode)[keyof typeof VectorQueryMode];

export type VectorQuery = {
  readonly mode: VectorQueryMode;
  readonly vector?: readonly number[];
  readonly text?: string;
  readonly k: number;
  readonly scopes: readonly PluginScope[];
};

export type VectorHit = { readonly id: string; readonly scope: PluginScope; readonly score: number };

export type VectorResult = {
  readonly hits: readonly VectorHit[];
  readonly truncated: boolean;
  readonly scanned: number;
  readonly generation: number | null;
  readonly state: S;
};

export type VectorGenerations = {
  readonly activeGeneration: number | null;
  readonly buildingGeneration: number | null;
};

export type VectorStatus = VectorGenerations & {
  readonly state: S;
  readonly model: string;
  readonly dimension: number;
  readonly metric: PluginDataVectorMetric;
  readonly reason: string | null;
};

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
  readonly from: string;
  readonly open: () => Promise<ISessionUnitOfWork>;
  readonly tenant: () => string;
  readonly embedder: () => TextEmbedder | null;
};

export const VECTOR_SCAN_LIMIT = 5000;
export const TEXT_SCAN_LIMIT = 2000;

const invalid = (message: string, detail: Readonly<Record<string, unknown>> = {}): SessionConflict => new (dataBindings().SessionConflict)(AiErrorCode.InvalidInput, message, detail);

export function vectorLifecycleOf(record: PluginVectorStateRecord): PluginDataVectorLifecycle {
  const active = record.activeGeneration;
  const building = record.buildingGeneration;
  switch (record.state) {
    case dataBindings().PluginDataVectorState.Backfilling:
      return { state: dataBindings().PluginDataVectorState.Backfilling, generation: building ?? 1 };
    case dataBindings().PluginDataVectorState.Ready:
      return { state: dataBindings().PluginDataVectorState.Ready, generation: active ?? 1 };
    case dataBindings().PluginDataVectorState.Migrating:
      return { state: dataBindings().PluginDataVectorState.Migrating, serving_generation: active ?? 0, building_generation: building ?? 1 };
    case dataBindings().PluginDataVectorState.Failed:
      return { state: dataBindings().PluginDataVectorState.Failed, reason: record.reason ?? "", serving_generation: active, failed_generation: building ?? 0 };
    default:
      return { state: dataBindings().PluginDataVectorState.Empty };
  }
}

function generationsOf(l: PluginDataVectorLifecycle): { activeGeneration: number | null; buildingGeneration: number | null; reason: string | null } {
  switch (l.state) {
    case dataBindings().PluginDataVectorState.Empty:
      return { activeGeneration: null, buildingGeneration: null, reason: null };
    case dataBindings().PluginDataVectorState.Backfilling:
      return { activeGeneration: null, buildingGeneration: l.generation, reason: null };
    case dataBindings().PluginDataVectorState.Ready:
      return { activeGeneration: l.generation, buildingGeneration: null, reason: null };
    case dataBindings().PluginDataVectorState.Migrating:
      return { activeGeneration: l.serving_generation, buildingGeneration: l.building_generation, reason: null };
    case dataBindings().PluginDataVectorState.Failed:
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

export const queueModelOf = (spec: Pick<VectorSpec, "model" | "dimension">): string => `${spec.model}@${spec.dimension}`;

const scopeKey = (scope: PluginScope, id: string): string => `${scope.kind}\u0000${scope.id}\u0000${id}`;

export function sourceTextOf(record: PluginRecord, from: string): string | null {
  const value = record.data[from];
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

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

  async ensure(spec: VectorSpec): Promise<VectorStatus> {
    return await this.unit(undefined, async (uow) => {
      const stored = await uow.pluginVectors.getState(this.key);
      const base = stored ?? dataBindings().newPluginVectorState({ ...this.key, model: spec.model, dimension: spec.dimension, metric: spec.metric });
      let lifecycle = vectorLifecycleOf(base);
      if (stored === null || lifecycle.state === dataBindings().PluginDataVectorState.Empty) {
        lifecycle = dataBindings().transitionVector(lifecycle, { kind: dataBindings().PluginDataVectorEventKind.BackfillStarted, generation: 1 }).state;
      } else if (dataBindings().vectorSpecChanged(base, spec)) {
        const known = Math.max(base.activeGeneration ?? 0, base.buildingGeneration ?? 0);
        lifecycle = dataBindings().transitionVector(lifecycle, { kind: dataBindings().PluginDataVectorEventKind.ModelChanged, generation: known + 1 }).state;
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

  async apply(event: PluginDataVectorEvent, uow?: ISessionUnitOfWork): Promise<VectorStatus | null> {
    return await this.unit(uow, async (u) => {
      const stored = await u.pluginVectors.getState(this.key);
      if (stored === null) {
        return null;
      }
      const next = dataBindings().transitionVector(vectorLifecycleOf(stored), event);
      return next.applied ? statusOf(await this.save(u, stored, next.state, stored)) : statusOf(stored);
    });
  }

  async finish(): Promise<"pending" | "ready"> {
    let retired: number | null = null;
    const status = await this.unit(undefined, async (uow) => {
      const stored = await uow.pluginVectors.getState(this.key);
      if (stored === null || (stored.state !== dataBindings().PluginDataVectorState.Backfilling && stored.state !== dataBindings().PluginDataVectorState.Migrating)) {
        return stored === null ? null : statusOf(stored);
      }
      const left = await uow.pluginVectors.listUnembedded(this.key, { model: queueModelOf(stored), limit: 1 });
      if (left.length > 0) {
        return statusOf(stored);
      }
      const building = stored.buildingGeneration as number;
      const event: PluginDataVectorEvent = stored.state === dataBindings().PluginDataVectorState.Backfilling ? { kind: dataBindings().PluginDataVectorEventKind.BackfillCompleted, generation: building } : { kind: dataBindings().PluginDataVectorEventKind.SwapDone, generation: building };
      const next = dataBindings().transitionVector(vectorLifecycleOf(stored), event);
      if (next.applied && stored.state === dataBindings().PluginDataVectorState.Migrating) {
        retired = stored.activeGeneration;
      }
      return statusOf(next.applied ? await this.save(uow, stored, next.state, stored) : stored);
    });
    if (retired !== null) {
      await this.unit(undefined, async (uow) => await uow.pluginVectors.deleteGeneration(this.key, retired as number));
    }
    return status?.state === dataBindings().PluginDataVectorState.Ready ? "ready" : "pending";
  }

  async fail(generation: number, reason: string): Promise<void> {
    await this.apply({ kind: dataBindings().PluginDataVectorEventKind.Failed, generation, reason });
  }

  async retry(): Promise<void> {
    await this.apply({ kind: dataBindings().PluginDataVectorEventKind.Retry });
  }

  async purge(uow: ISessionUnitOfWork): Promise<void> {
    const stored = await uow.pluginVectors.getState(this.key);
    if (stored === null) {
      return;
    }
    for (let generation = 1; generation <= Math.max(stored.activeGeneration ?? 0, stored.buildingGeneration ?? 0); generation += 1) {
      await uow.pluginVectors.deleteGeneration(this.key, generation);
    }
    await uow.pluginVectors.putState({ ...stored, state: dataBindings().PluginDataVectorState.Empty, activeGeneration: null, buildingGeneration: null, reason: null });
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

  async write(uow: ISessionUnitOfWork, state: PluginVectorStateRecord, generation: number, recordId: string, scope: PluginScope, vector: readonly number[]): Promise<void> {
    await uow.pluginVectors.put(
      dataBindings().newPluginVector({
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
      const generation = state === null ? null : dataBindings().servingGeneration(vectorLifecycleOf(state));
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
      return { hits, truncated, scanned, generation, state: state?.state ?? dataBindings().PluginDataVectorState.Empty };
    });
  }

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

function shadow(scopes: readonly PluginScope[], hits: readonly VectorHit[]): VectorHit[] {
  const priority = (hit: VectorHit): number => scopes.findIndex((s) => s.kind === hit.scope.kind && s.id === hit.scope.id);
  const best = new Map<string, number>();
  for (const hit of hits) {
    best.set(hit.id, Math.max(best.get(hit.id) ?? -1, priority(hit)));
  }
  return hits.filter((hit) => best.get(hit.id) === priority(hit));
}
