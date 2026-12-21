
import { AsyncLock } from "../Async";
import type { IClock } from "../Clock";
import { systemClock } from "../Clock";
import type { IAiCatalogue } from "./Lookup";
import { AiModelSource, providerModelAddress } from "./Cards";
import type { AiLab, AiLabModel, AiProvider, AiProviderModel } from "./Cards";
import { ModelMetadataCache } from "./Metadata";
import type { MetadataRefresh, MetadataState } from "./Metadata";

export type Discover = (provider: AiProvider) => Promise<AiProviderModel[]>;
export type Describe = (provider: AiProvider, modelId: string) => AiProviderModel | null;

const DiscoveryKind = { Ready: "ready", Failed: "failed" } as const;
type Discovery = (
  | { readonly kind: typeof DiscoveryKind.Ready; readonly models: ReadonlyMap<string, AiProviderModel> }
  | { readonly kind: typeof DiscoveryKind.Failed; readonly error: unknown }
);
type DiscoverySnapshot = { readonly at: number; readonly result: Discovery };
const NO_DISCOVERY: Discovery = { kind: DiscoveryKind.Ready, models: new Map() };

export type InMemoryCatalogueOptions = {
  readonly providers?: Iterable<AiProvider>;
  readonly providerModels?: Iterable<AiProviderModel>;
  readonly labs?: Iterable<AiLab>;
  readonly labModels?: Iterable<AiLabModel>;
  readonly discoverers?: Readonly<Record<string, Discover>>;
  readonly describers?: Readonly<Record<string, Describe>>;
  readonly clock?: IClock;
  readonly ttlSeconds?: number;
  readonly metadataRefreshers?: Readonly<Record<string, MetadataRefresh>>;
  readonly metadataTtlSeconds?: number;
};

export class InMemoryCatalogue implements IAiCatalogue {
  private readonly providersById = new Map<string, AiProvider>();
  private readonly catalogued = new Map<string, AiProviderModel>();
  private readonly labs = new Map<string, AiLab>();
  private readonly labModels = new Map<string, AiLabModel>();
  private readonly discoverers: Readonly<Record<string, Discover>>;
  private readonly describers: Readonly<Record<string, Describe>>;
  private readonly clock: IClock;
  private readonly ttl: number;
  private readonly discovered = new Map<string, DiscoverySnapshot>();
  private readonly discovering = new Map<string, AsyncLock>();
  private readonly metadata: ModelMetadataCache;
  private readonly metadataRefreshers: Readonly<Record<string, MetadataRefresh>>;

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
    this.metadata = new ModelMetadataCache(this.clock, options.metadataTtlSeconds);
    this.metadataRefreshers = { ...options.metadataRefreshers };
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
      await this.refreshMetadata(wanted.providerId);
      return this.withMetadata(catalogued);
    }
    const discovery = await this.discover(wanted.providerId);
    if (discovery.kind === DiscoveryKind.Failed) throw discovery.error;
    const found = discovery.models.get(address);
    if (found !== undefined) {
      return found;
    }
    const provider = this.providersById.get(wanted.providerId);
    const describe = this.describers[wanted.providerId];
    return provider !== undefined && describe !== undefined ? describe(provider, wanted.id) : null;
  }

  async providerModels(providerId: string): Promise<AiProviderModel[]> {
    await this.refreshMetadata(providerId);
    const discovery = await this.discover(providerId);
    const merged = new Map(discovery.kind === DiscoveryKind.Ready ? discovery.models : undefined);
    for (const [address, model] of this.catalogued) {
      if (model.providerId === providerId) {
        merged.set(address, this.withMetadata(model));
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

  metadataStatus(providerId: string): MetadataState { return this.metadata.status(providerId); }

  /** The registry owner calls this when replacing or disposing this catalogue snapshot. */
  cancelMetadata(): void { for (const providerId of this.providersById.keys()) this.metadata.cancel(providerId); }

  private async refreshMetadata(providerId: string): Promise<void> {
    const provider = this.providersById.get(providerId);
    const refresh = this.metadataRefreshers[providerId];
    const identities = new Set([...this.catalogued.values()].filter(model => model.providerId === providerId && model.enabled).map(model => model.id));
    if (provider?.enabled && refresh !== undefined && identities.size > 0) await this.metadata.read(provider, identities, refresh);
  }

  /** Refresh is beneath every explicit layer; route-scoped facts cannot become a general execution ceiling. */
  private withMetadata(model: AiProviderModel): AiProviderModel {
    const metadata = this.metadata.status(model.providerId).data.find(row => row.modelId === model.id);
    if (metadata === undefined) return model;
    const provider = this.providersById.get(model.providerId)!;
    const card = model.labModelId === undefined ? undefined : this.labModels.get(model.labModelId);
    const context = metadata.limits.contextTokens;
    const output = metadata.limits.maxOutputTokens;
    const prompt = metadata.limits.maxPromptTokens;
    const contextTokens = model.settings.input.maxTokens ?? provider.modelDefaults.input.maxTokens ?? card?.settings.input.maxTokens ?? (context?.source.scope === "model" ? context.value : undefined);
    const outputTokens = model.settings.output.maxTokens ?? provider.modelDefaults.output.maxTokens ?? card?.settings.output.maxTokens ?? (output?.source.scope === "model" ? output.value : undefined);
    return {
      ...model,
      maxPromptTokens: model.maxPromptTokens ?? (prompt?.source.scope === "model" ? prompt.value : undefined),
      settings: {
        ...model.settings,
        input: { ...model.settings.input, ...(model.settings.input.maxTokens === undefined && provider.modelDefaults.input.maxTokens === undefined && card?.settings.input.maxTokens === undefined && contextTokens !== undefined ? { maxTokens: contextTokens } : {}) },
        output: { ...model.settings.output, ...(model.settings.output.maxTokens === undefined && provider.modelDefaults.output.maxTokens === undefined && card?.settings.output.maxTokens === undefined && outputTokens !== undefined ? { maxTokens: outputTokens } : {}) },
      },
    };
  }

  private async discover(providerId: string): Promise<Discovery> {
    const provider = this.providersById.get(providerId);
    const discover = this.discoverers[providerId];
    if (provider === undefined || discover === undefined || provider.modelSource !== AiModelSource.Discovered) {
      return NO_DISCOVERY;
    }
    let mutex = this.discovering.get(providerId);
    if (mutex === undefined) {
      mutex = new AsyncLock();
      this.discovering.set(providerId, mutex);
    }
    return mutex.run(async () => {
      const now = this.clock.now().getTime() / 1000;
      const cached = this.discovered.get(providerId);
      const effectiveTtl = cached?.result.kind === DiscoveryKind.Failed ? Math.min(this.ttl, 5) : this.ttl;
      if (cached !== undefined && now - cached.at < effectiveTtl) {
        return cached.result;
      }
      let result: Discovery;
      try {
        const models = new Map((await discover(provider)).map((model) => [providerModelAddress(model), model]));
        result = { kind: DiscoveryKind.Ready, models };
      } catch (error) {
        console.warn(`Model discovery failed for ${providerId}. Configured offerings remain listed.`);
        result = { kind: DiscoveryKind.Failed, error };
      }
      this.discovered.set(providerId, { at: this.clock.now().getTime() / 1000, result });
      return result;
    });
  }
}
