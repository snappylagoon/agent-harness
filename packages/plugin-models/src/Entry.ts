import type { IModelEntry } from "@agent-harness/plugin-sdk";

import {
  mergePricing,
  resolve,
  strictCapabilities,
  type AiLab,
  type AiLabModel,
  type AiProvider,
  type AiProviderModel,
  type AiPricing,
} from "@agent-harness/plugin-sdk";

export interface IModelCatalogueEntry extends IModelEntry {
  readonly key?: string;
  readonly providerModel: AiProviderModel;
  readonly lab?: AiLab;
  readonly labModel?: AiLabModel;
  readonly pricing?: AiPricing;
  readonly discount?: number;
}

export function modelAddress(model: AiProviderModel): string {
  return `${model.providerId}:${model.id}`;
}

export type ModelEntryExtras = {
  readonly provider?: AiProvider;
  readonly key?: string;
  readonly lab?: AiLab;
  readonly labModel?: AiLabModel;
};

export function modelEntry(model: AiProviderModel, extras: ModelEntryExtras = {}): IModelCatalogueEntry {
  let capabilities: Record<string, unknown> | undefined;
  try {
    capabilities = {
      ...(extras.provider === undefined ? strictCapabilities(model.settings) : resolve(extras.provider, model, extras.labModel).capabilities),
    };
  } catch {
    capabilities = undefined;
  }
  const key = model.key ?? extras.key;
  const pricing = mergePricing(extras.labModel?.pricing, model.pricing);
  return {
    provider: model.providerId,
    address: model.id,
    providerModel: model,
    ...(key === undefined ? {} : { key }),
    ...(extras.lab === undefined ? {} : { lab: extras.lab }),
    ...(extras.labModel === undefined ? {} : { labModel: extras.labModel }),
    ...(pricing === undefined ? {} : { pricing }),
    ...(model.discount === undefined ? {} : { discount: model.discount }),
    ...(capabilities === undefined ? {} : { capabilities }),
  };
}
