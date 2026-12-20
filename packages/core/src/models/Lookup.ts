
import { z } from "zod";

import { systemClock } from "../Clock";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { aiCallError } from "../generation/Result";
import { AiOutputModality, produces } from "./Capabilities";
import { AiResolutionError, parseProviderModel, providerModelAddress } from "./Cards";
import type { AiLab, AiLabModel, AiProvider, AiProviderModel, AiResolvedModel } from "./Cards";
import { resolve } from "./Resolve";
import type { MetadataState } from "./Metadata";

export interface IAiCatalogue {
  /** Ephemeral refresh evidence, including stale data retained after a failure. */
  metadataStatus?(providerId: string): MetadataState;
  provider(providerId: string): Promise<AiProvider | null>;

  providerModel(wanted: AiProviderModel): Promise<AiProviderModel | null>;

  labModel(labModelId: string): Promise<AiLabModel | null>;

  providers(): Promise<AiProvider[]>;

  providerModels(providerId: string): Promise<AiProviderModel[]>;

  linksOf(cardId: string): Promise<AiProviderModel[]>;
}

export interface IAiModelDiscovery {
  discover(provider: AiProvider): Promise<AiProviderModel[]>;
}

function unresolved(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

export async function resolveAddress(
  catalogue: IAiCatalogue,
  address: string | AiProviderModel,
  now: Date = systemClock.now(),
): Promise<AiResolvedModel | AiCallError> {
  let parsed: AiProviderModel;
  try {
    parsed = typeof address === "string" ? parseProviderModel(address) : address;
  } catch (error) {
    return unresolved("malformed_address", errorMessage(error));
  }
  const provider = await catalogue.provider(parsed.providerId);
  if (provider === null) {
    return unresolved("unknown_provider", `no provider '${parsed.providerId}' in the catalogue`);
  }
  if (!provider.enabled) {
    return unresolved("provider_disabled", `provider '${provider.id}' is disabled`);
  }
  const providerModel = await catalogue.providerModel(parsed);
  if (providerModel === null) {
    return unresolved("unknown_model", `provider '${provider.id}' serves no model '${parsed.id}'`);
  }
  if (!providerModel.enabled) {
    return unresolved("model_disabled", `${providerModelAddress(parsed)} is disabled`);
  }
  let labModel: AiLabModel | null = null;
  if (providerModel.labModelId !== undefined) {
    labModel = await catalogue.labModel(providerModel.labModelId);
    if (labModel === null) {
      return unresolved(
        "unknown_lab_model",
        `${providerModelAddress(parsed)} names lab model '${providerModel.labModelId}'`,
      );
    }
  }
  try {
    return resolve(provider, providerModel, labModel, now);
  } catch (error) {
    if (error instanceof AiResolutionError) {
      return unresolved("unresolvable_settings", error.message);
    }
    throw error;
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => issue.message).join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}

export function isResolvedModel(value: AiResolvedModel | AiCallError): value is AiResolvedModel {
  return "capabilities" in value && "provider" in value;
}

export async function listResolved(
  catalogue: IAiCatalogue,
  options: { readonly providerId?: string; readonly modality?: AiOutputModality } = {},
): Promise<AiResolvedModel[]> {
  const resolved: AiResolvedModel[] = [];
  for (const provider of await catalogue.providers()) {
    if (!provider.enabled || (options.providerId !== undefined && provider.id !== options.providerId)) {
      continue;
    }
    for (const providerModel of await catalogue.providerModels(provider.id)) {
      const result = await resolveAddress(catalogue, providerModel);
      if (isResolvedModel(result) && (options.modality === undefined || produces(result.capabilities, options.modality))) {
        resolved.push(result);
      }
    }
  }
  return resolved;
}
