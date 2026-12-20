import { HarnessAvailability, type HarnessId } from "@agent-harness/core";

import { UNPROBED, type HarnessAvailabilityState } from "./Availability";
import { HarnessModelSource, descriptorOf, type HarnessModelRow } from "./Descriptors";

export type HarnessModelView = { readonly id: string; readonly name: string; readonly isDefault: boolean; readonly reasoning?: HarnessModelRow["reasoning"] };

export type HarnessModelList = {
  readonly harnessId: HarnessId;
  readonly state: HarnessAvailability;
  readonly source: HarnessModelSource;
  readonly probeId: number;
  readonly models: readonly HarnessModelView[];
};

export type HarnessModelDiscover = (id: HarnessId) => Promise<readonly HarnessModelRow[] | null>;

const NO_DISCOVERY: HarnessModelDiscover = () => Promise.resolve(null);

const viewOf = (row: HarnessModelRow): HarnessModelView => ({ id: row.id, name: row.name, isDefault: row.default === true, ...(row.reasoning === undefined ? {} : { reasoning: row.reasoning }) });

const wireState = (state: HarnessAvailabilityState): HarnessAvailability => (state.kind === UNPROBED ? HarnessAvailability.Missing : state.kind);

export function harnessModels(id: HarnessId, state: HarnessAvailabilityState, discovered: readonly HarnessModelRow[] | null): HarnessModelList {
  const base = { harnessId: id, state: wireState(state), probeId: state.probeId };
  if (state.kind !== HarnessAvailability.Ready) {
    return { ...base, source: descriptorOf(id).modelDiscovery.source, models: [] };
  }
  if (discovered !== null && discovered.length > 0) {
    return { ...base, source: descriptorOf(id).modelDiscovery.source === HarnessModelSource.AppServer ? HarnessModelSource.AppServer : HarnessModelSource.Acp, models: discovered.map(viewOf) };
  }
  return { ...base, source: HarnessModelSource.Descriptor, models: descriptorOf(id).models.map(viewOf) };
}

type Entry = { readonly probeId: number; readonly list: HarnessModelList };

export class HarnessModelCache {
  readonly #discover: HarnessModelDiscover;
  readonly #entries = new Map<HarnessId, Entry>();
  readonly #newest = new Map<HarnessId, number>();

  constructor(discover: HarnessModelDiscover = NO_DISCOVERY) {
    this.#discover = discover;
  }

  async list(id: HarnessId, state: HarnessAvailabilityState): Promise<HarnessModelList> {
    const probeId = state.probeId;
    const newest = this.#newest.get(id) ?? -1;
    if (probeId > newest) {
      this.#newest.set(id, probeId);
      this.#entries.delete(id);
    }
    const hit = this.#entries.get(id);
    if (hit !== undefined && hit.probeId === probeId) {
      return hit.list;
    }
    let discovered: readonly HarnessModelRow[] | null = null;
    if (state.kind === HarnessAvailability.Ready && descriptorOf(id).modelDiscovery.source !== HarnessModelSource.Descriptor) {
      try {
        discovered = await this.#discover(id);
      } catch {
        discovered = null;
      }
    }
    const list = harnessModels(id, state, discovered);
    if (probeId >= (this.#newest.get(id) ?? -1)) {
      this.#entries.set(id, { probeId, list });
    }
    return list;
  }
}
