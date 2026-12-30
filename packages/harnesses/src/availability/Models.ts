import { HarnessAvailability, HarnessId } from "@agent-harness/core/Authoring";

import { UNPROBED, type HarnessAvailabilityState } from "./Availability";
import { HarnessModelSource, descriptorOf, type HarnessModelLimits, type HarnessModelRow, type HarnessModelTokenLimit } from "./Descriptors";

/** One model as `harnesses.models` lists it. */
export type HarnessModelView = { readonly id: string; readonly name: string; readonly isDefault: boolean; readonly reasoning?: HarnessModelRow["reasoning"]; readonly limits?: HarnessModelLimits };

/** The models of one harness, where they came from, and the harness state they were answered for. */
export type HarnessModelList = {
  readonly harnessId: HarnessId;
  readonly state: HarnessAvailability;
  readonly source: HarnessModelSource;
  readonly probeId: number;
  readonly models: readonly HarnessModelView[];
};

/**
 * The discovery seam. Steps h4 and h5 fill it for ACP harnesses (`session/new` answers the models). `null` means "nothing discovered":
 * the descriptor list answers. A throw is read the same way.
 */
export type HarnessModelDiscover = (id: HarnessId) => Promise<readonly HarnessModelRow[] | null>;

const NO_DISCOVERY: HarnessModelDiscover = () => Promise.resolve(null);

/** Invalid values or provenance for a different identity say nothing about this model. */
function verifiedLimit(limit: HarnessModelTokenLimit | undefined, modelId: string): HarnessModelTokenLimit | undefined {
  if (typeof limit !== "object" || limit === null || !Number.isSafeInteger(limit.value) || limit.value <= 0) return undefined;
  const source = limit.source;
  if (typeof source !== "object" || source === null || source.modelId !== modelId || !Object.values(HarnessModelSource).includes(source.kind) ||
    source.scope !== "installed_model" || typeof source.field !== "string" || source.field.trim() === "" ||
    typeof source.retrievedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(source.retrievedAt) || !Number.isFinite(Date.parse(source.retrievedAt)) ||
    (source.harnessVersion !== undefined && (typeof source.harnessVersion !== "string" || source.harnessVersion.trim() === ""))) return undefined;
  return limit;
}

function viewOf(row: HarnessModelRow): HarnessModelView {
  const limits: HarnessModelLimits = {
    contextTokens: verifiedLimit(row.limits?.contextTokens, row.id),
    maxPromptTokens: verifiedLimit(row.limits?.maxPromptTokens, row.id),
    maxOutputTokens: verifiedLimit(row.limits?.maxOutputTokens, row.id),
  };
  return {
    id: row.id, name: row.name, isDefault: row.default === true,
    ...(row.reasoning === undefined ? {} : { reasoning: row.reasoning }),
    ...(Object.values(limits).some(limit => limit !== undefined) ? { limits } : {}),
  };
}

/** `unprobed` is not a wire value: read it as missing, like `harnesses.status` does. */
const wireState = (state: HarnessAvailabilityState): HarnessAvailability => (state.kind === UNPROBED ? HarnessAvailability.Missing : state.kind);

/**
 * Pure: the models of one harness. Only a ready harness lists models; any other state answers an empty list with its state.
 * `discovered` (rows from ACP discovery, or null) wins over the descriptor list when it is not empty.
 */
export function harnessModels(id: HarnessId, state: HarnessAvailabilityState, discovered: readonly HarnessModelRow[] | null): HarnessModelList {
  const base = { harnessId: id, state: wireState(state), probeId: state.probeId };
  if (state.kind !== HarnessAvailability.Ready) {
    return { ...base, source: descriptorOf(id).modelDiscovery.source, models: [] };
  }
  if (discovered !== null && discovered.length > 0) {
    return { ...base, source: descriptorOf(id).modelDiscovery.source, models: discovered.map(viewOf) };
  }
  if (id === HarnessId.ClaudeCode) return { ...base, source: HarnessModelSource.ClaudeCli, models: [] };
  if (id === HarnessId.OpenCode) return { ...base, source: HarnessModelSource.Acp, models: [] };
  return { ...base, source: HarnessModelSource.Descriptor, models: descriptorOf(id).models.map(viewOf) };
}

const ModelCacheState = { Loading: "loading", Ready: "ready" } as const;
type Entry =
  | { readonly kind: typeof ModelCacheState.Loading; readonly probeId: number; readonly result: Promise<HarnessModelList> }
  | { readonly kind: typeof ModelCacheState.Ready; readonly probeId: number; readonly list: HarnessModelList };

/**
 * One state per harness: empty -> loading -> ready; a newer probe replaces either state with loading.
 * Duplicate or older requests read that state. A stale completion reads the newer entry instead of returning obsolete models.
 */
export class HarnessModelCache {
  readonly #discover: HarnessModelDiscover;
  readonly #entries = new Map<HarnessId, Entry>();

  constructor(discover: HarnessModelDiscover = NO_DISCOVERY) {
    this.#discover = discover;
  }

  /** The models for `state`. A ready harness is discovered at most once per probe id. */
  async list(id: HarnessId, state: HarnessAvailabilityState): Promise<HarnessModelList> {
    const hit = this.#entries.get(id);
    if (hit !== undefined && hit.probeId >= state.probeId) return this.#read(hit);
    // Defer discovery until the loading entry is owned by the map, including a synchronous discoverer.
    const result = Promise.resolve().then(() => this.#load(id, state));
    this.#entries.set(id, { kind: ModelCacheState.Loading, probeId: state.probeId, result });
    return result;
  }

  #read(entry: Entry): Promise<HarnessModelList> {
    switch (entry.kind) {
      case ModelCacheState.Loading: return entry.result;
      case ModelCacheState.Ready: return Promise.resolve(entry.list);
    }
  }

  async #load(id: HarnessId, state: HarnessAvailabilityState): Promise<HarnessModelList> {
    let discovered: readonly HarnessModelRow[] | null = null;
    if (state.kind === HarnessAvailability.Ready && descriptorOf(id).modelDiscovery.source !== HarnessModelSource.Descriptor) {
      try {
        discovered = await this.#discover(id);
      } catch {
        discovered = null;
      }
    }
    const list = harnessModels(id, state, discovered);
    const current = this.#entries.get(id)!;
    if (current.probeId > state.probeId) return this.#read(current);
    this.#entries.set(id, { kind: ModelCacheState.Ready, probeId: state.probeId, list });
    return list;
  }
}
