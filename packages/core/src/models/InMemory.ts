/** The in-memory catalogue: the `IAiCatalogue` built from values, with optional discovery and description. */

import { AsyncLock } from "../Async";
import type { IClock } from "../Clock";
import { systemClock } from "../Clock";
import type { IAiCatalogue } from "./Lookup";
import { AiModelSource, providerModelAddress } from "./Cards";
import type { AiLab, AiLabModel, AiProvider, AiProviderModel } from "./Cards";

export type Discover = (provider: AiProvider) => Promise<AiProviderModel[]>;
/** A model from its id alone, or null; no I/O. */
export type Describe = (provider: AiProvider, modelId: string) => AiProviderModel | null;

export type InMemoryCatalogueOptions = {
  readonly providers?: Iterable<AiProvider>;
  readonly providerModels?: Iterable<AiProviderModel>;
  readonly labs?: Iterable<AiLab>;
  readonly labModels?: Iterable<AiLabModel>;
  readonly discoverers?: Readonly<Record<string, Discover>>;
  readonly describers?: Readonly<Record<string, Describe>>;
  readonly clock?: IClock;
  readonly ttlSeconds?: number;
};

/**
 * The catalogue built from values: for tests, for the platform until a registry exists, and for a pod that receives its
 * catalogue in the invoke payload.
 *
 * A provider with `modelSource: discovered` lists its models through `discoverers[provider.id]`; the answer is cached
 * for `ttlSeconds`, and a catalogued provider model for the same address still wins over a discovered one, so one
 * override row never needs a table. A provider that can describe a model from its id (`describers`, Bedrock's) is asked
 * last: a catalogued model, then a discovered one, then a described one.
 */
export class InMemoryCatalogue implements IAiCatalogue {
  private readonly providersById = new Map<string, AiProvider>();
  private readonly catalogued = new Map<string, AiProviderModel>();
  private readonly labs = new Map<string, AiLab>();
  private readonly labModels = new Map<string, AiLabModel>();
  private readonly discoverers: Readonly<Record<string, Discover>>;
  private readonly describers: Readonly<Record<string, Describe>>;
  private readonly clock: IClock;
  private readonly ttl: number;
  private readonly discovered = new Map<string, { readonly at: number; readonly models: Map<string, AiProviderModel> }>();
  private readonly discovering = new Map<string, AsyncLock>();

  constructor(options: InMemoryCatalogueOptions = {}) {
    for (const provider of options.providers ?? []) {
      this.providersById.set(provider.id, provider);
    }
    for (const providerModel of options.providerModels ?? []) {
      if (!this.providersById.has(providerModel.providerId)) {
        throw new Error(`${providerModelAddress(providerModel)} names an unknown provider`);
      }
      this.catalogued.set(providerModelAddress(providerModel), providerModel);
    }
    for (const lab of options.labs ?? []) {
      this.labs.set(lab.id, lab);
    }
    for (const labModel of options.labModels ?? []) {
      this.labModels.set(labModel.id, labModel);
    }
    for (const labModel of this.labModels.values()) {
      if (this.labs.size > 0 && !this.labs.has(labModel.labId)) {
        throw new Error(`lab model '${labModel.id}' names an unknown lab '${labModel.labId}'`);
      }
    }
    this.discoverers = { ...options.discoverers };
    this.describers = { ...options.describers };
    this.clock = options.clock ?? systemClock;
    this.ttl = options.ttlSeconds ?? 60;
  }

  async provider(providerId: string): Promise<AiProvider | null> {
    return this.providersById.get(providerId) ?? null;
  }

  async providers(): Promise<AiProvider[]> {
    return [...this.providersById.values()];
  }

  async labModel(labModelId: string): Promise<AiLabModel | null> {
    return this.labModels.get(labModelId) ?? null;
  }

  async providerModel(wanted: AiProviderModel): Promise<AiProviderModel | null> {
    const address = providerModelAddress(wanted);
    const catalogued = this.catalogued.get(address);
    if (catalogued !== undefined) {
      return catalogued;
    }
    const found = (await this.discover(wanted.providerId)).get(address);
    if (found !== undefined) {
      return found;
    }
    const provider = this.providersById.get(wanted.providerId);
    const describe = this.describers[wanted.providerId];
    return provider !== undefined && describe !== undefined ? describe(provider, wanted.id) : null;
  }

  async providerModels(providerId: string): Promise<AiProviderModel[]> {
    const merged = new Map(await this.discover(providerId));
    for (const [address, model] of this.catalogued) {
      if (model.providerId === providerId) {
        merged.set(address, model);
      }
    }
    return [...merged.values()];
  }

  async linksOf(cardId: string): Promise<AiProviderModel[]> {
    const links: AiProviderModel[] = [];
    for (const providerId of this.providersById.keys()) {
      links.push(...(await this.providerModels(providerId)).filter((model) => model.labModelId === cardId));
    }
    return links;
  }

  private async discover(providerId: string): Promise<Map<string, AiProviderModel>> {
    const provider = this.providersById.get(providerId);
    const discover = this.discoverers[providerId];
    if (provider === undefined || discover === undefined || provider.modelSource !== AiModelSource.Discovered) {
      return new Map();
    }
    let mutex = this.discovering.get(providerId);
    if (mutex === undefined) {
      mutex = new AsyncLock();
      this.discovering.set(providerId, mutex);
    }
    return mutex.run(async () => {
      const now = this.clock.now().getTime() / 1000;
      const cached = this.discovered.get(providerId);
      if (cached !== undefined && now - cached.at < this.ttl) {
        return cached.models;
      }
      const models = new Map((await discover(provider)).map((model) => [providerModelAddress(model), model]));
      this.discovered.set(providerId, { at: now, models });
      return models;
    });
  }
}
