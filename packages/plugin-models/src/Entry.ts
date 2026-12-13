import type { IModelEntry } from "@agent-harness/kernel";

import {
  mergePricing,
  resolve,
  strictCapabilities,
  type AiLab,
  type AiLabModel,
  type AiProvider,
  type AiProviderModel,
  type AiPricing,
} from "@agent-harness/core";

/**
 * A `models` registry entry that also carries the catalogue's values, so the resolver can rebuild the layers (lab, lab model,
 * provider model) from the registries and a client resolves exactly what the files say.
 */
export interface IModelCatalogueEntry extends IModelEntry {
  /** The short catalogue key (`sonnet55`), when the offering had one. */
  readonly key?: string;
  /** The offering as the client resolves it (the provider's side of the address). */
  readonly providerModel: AiProviderModel;
  /** The lab that made the model, when the offering names a card. */
  readonly lab?: AiLab;
  /** The model card the offering names. */
  readonly labModel?: AiLabModel;
  /** What a call costs: the card's list price with the offering's pricing laid over it; unset: unpriced. */
  readonly pricing?: AiPricing;
  /** The offering's discount (a fraction 0..1), when it has one. */
  readonly discount?: number;
}

/** The registry id of a model: its address, `<provider>:<model id>`. */
export function modelAddress(model: AiProviderModel): string {
  return `${model.providerId}:${model.id}`;
}

export type ModelEntryExtras = {
  /** The provider row: with it the entry's `capabilities` are what the address resolves to (the card, the provider's defaults, the offering). */
  readonly provider?: AiProvider;
  readonly key?: string;
  readonly lab?: AiLab;
  readonly labModel?: AiLabModel;
};

export function modelEntry(model: AiProviderModel, extras: ModelEntryExtras = {}): IModelCatalogueEntry {
  let capabilities: Record<string, unknown> | undefined;
  try {
    // with the provider row, what the address resolves to; without one, the offering's own settings, which are complete only
    // when it names no card (a test double, an inline row)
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
