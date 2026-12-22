/**
 * The host methods of models and usage (docs/specs/PROTOCOL_CATALOGUE.md 4.8): the model catalogue as the registries hold it, and
 * what sessions have used. Functions over the host's `withEnv` and kernel; `Host.ts` delegates in one line each.
 */

import { AiErrorCode, AiReasoningEffort, decisionEligibility, isResolvedModel, parseProviderModel, resolveModelMetadata } from "@agent-harness/core";
import type { AiLabModel, DecisionEligibilityKind, ResolvedModelMetadata, MetadataState } from "@agent-harness/core";
import type { IModelCatalogueEntry } from "@agent-harness/plugin-models/Entry";
import { SessionConflict, SessionNotFound, SessionRefused, countActiveTurns, getSessionUsage, listTurnCalls, usageReport } from "@agent-harness/sessions/services";
import type {
  CountActiveTurnsInput,
  CountActiveTurnsOutput,
  GetSessionUsageInput,
  ListTurnCallsInput,
  UsageReportInput,
  UsageReportOutput,
} from "@agent-harness/sessions/services";
import type { IHost } from "../Host";

type AiResolvedModel = Extract<Awaited<ReturnType<IHost["client"]["resolve"]>>, { readonly capabilities: unknown }>;

/** One model offering as a client sees it: the provider's `connection` and `credential_ref` are never part of it. */
export type ModelOffering = {
  /** `<provider>:<model>`. */
  readonly address: string;
  readonly key: string | null;
  readonly providerId: string;
  readonly modelId: string;
  readonly name: string | null;
  readonly lab: NonNullable<IModelCatalogueEntry["lab"]> | null;
  readonly labModel: {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly expiresOn: string | null;
    readonly knowledgeCutoff: string | null;
    readonly tokenizer: string | null;
    readonly instructType: string | null;
    readonly isModerated: boolean | null;
  } | null;
  readonly capabilities: ResolvedModelMetadata["capabilities"];
  /** Independently advertised prompt ceiling; absent or null means unknown, never the context window. */
  readonly maxPromptTokens?: number | null;
  readonly sources?: ResolvedModelMetadata["sources"];
  /** Availability does not imply executable settings. A call still goes through strict resolution. */
  readonly resolutionError?: string | null;
  /** Automatic metadata evidence for this exact identity, separate from effective configured limits. */
  readonly metadataRefresh?: MetadataState;
  /** The card's list price with the offering's own laid over it; null: unpriced. */
  readonly pricing: NonNullable<AiResolvedModel["pricing"]> | null;
  readonly discount: number | null;
  readonly enabled: boolean;
  readonly deprecated: boolean;
  /** How the model serves a decision call, from its capabilities (`decisionEligibility` in core). */
  readonly decision?: DecisionEligibilityKind;
};

/** Codes of `core/models/Lookup.ts`, and the class of refusal each is (the wire statuses 422, 404, 409, 404, 409, 422). */
const LOOKUP_CLASSES = {
  malformed_address: SessionRefused,
  unknown_provider: SessionNotFound,
  provider_disabled: SessionConflict,
  unknown_model: SessionNotFound,
  model_disabled: SessionConflict,
  unknown_lab_model: SessionRefused,
  unresolvable_settings: SessionRefused,
} as const;

function entriesOf(host: IHost): readonly { readonly id: string; readonly entry: IModelCatalogueEntry }[] {
  return host.kernel.root.models
    .list()
    .filter((row) => (row.entry as Partial<IModelCatalogueEntry>).providerModel !== undefined)
    .map((row) => ({ id: row.id, entry: row.entry as IModelCatalogueEntry }));
}

export function offeringOf(resolved: AiResolvedModel, entry: IModelCatalogueEntry | undefined): ModelOffering {
  return modelOfferingOf({ ...resolved, sources: resolved.sources ?? {} }, entry, entry?.labModel, decisionEligibility(resolved.capabilities).kind);
}

type OfferingMetadata = Pick<AiResolvedModel, "model" | "defaults" | "pricing" | "discount" | "deprecated"> & ResolvedModelMetadata;

function modelOfferingOf(resolved: OfferingMetadata, entry: IModelCatalogueEntry | undefined, card?: AiLabModel, decision?: DecisionEligibilityKind): ModelOffering {
  return {
    address: `${resolved.model.providerId}:${resolved.model.id}`,
    key: entry?.key ?? resolved.model.key ?? null,
    providerId: resolved.model.providerId,
    modelId: resolved.model.id,
    name: resolved.model.name ?? resolved.model.providerName ?? card?.name ?? null,
    lab: entry?.lab ?? null,
    labModel:
      card === undefined
        ? null
        : {
            id: card.id,
            name: card.name,
            description: card.description ?? null,
            expiresOn: card.expiresOn ?? null,
            knowledgeCutoff: card.knowledgeCutoff ?? null,
            tokenizer: card.tokenizer ?? null,
            instructType: card.instructType ?? null,
            isModerated: card.isModerated ?? null,
          },
    capabilities: { ...resolved.capabilities, input: { ...resolved.capabilities.input, ...(resolved.capabilities.input.reasoning === undefined && resolved.defaults.reasoning === undefined ? {} : { reasoning: {
      ...resolved.capabilities.input.reasoning,
      ...(resolved.defaults.reasoning === undefined ? {} : { defaultEffort: resolved.defaults.reasoning, defaultEnabled: resolved.defaults.reasoning !== AiReasoningEffort.Off }),
    } }) } },
    maxPromptTokens: resolved.model.maxPromptTokens ?? null,
    sources: resolved.sources,
    pricing: resolved.pricing ?? null,
    discount: resolved.discount ?? null,
    enabled: resolved.model.enabled,
    deprecated: resolved.deprecated,
    decision,
  };
}

/** Every enabled catalogue offering, including discovered identities and incomplete metadata. */
export async function listModels(host: IHost, input: { readonly providerId?: string } = {}): Promise<readonly ModelOffering[]> {
  const offerings: ModelOffering[] = [];
  for (const provider of await host.client.catalogue.providers()) {
    if (!provider.enabled || (input.providerId !== undefined && provider.id !== input.providerId)) continue;
    for (const model of await host.client.catalogue.providerModels(provider.id)) {
      if (!model.enabled) continue;
      offerings.push(await getModel(host, { address: `${provider.id}:${model.id}` }));
    }
  }
  return offerings;
}

/** One offering by its address (`<provider>:<model>`, split on the first colon) or catalogue key; a coded refusal when it does not resolve. */
export async function getModel(host: IHost, input: { readonly address: string }): Promise<ModelOffering> {
  const byKey = entriesOf(host).find((row) => row.entry.key === input.address);
  const address = byKey === undefined ? input.address : `${byKey.entry.providerModel.providerId}:${byKey.entry.providerModel.id}`;
  const resolved = await host.client.resolve(address);
  if (!isResolvedModel(resolved)) {
    if (resolved.code === AiErrorCode.UnresolvableSettings) {
      const wanted = parseProviderModel(address);
      const catalogue = host.client.catalogue;
      const provider = await catalogue.provider(wanted.providerId);
      const model = await catalogue.providerModel(wanted);
      if (provider?.enabled && model?.enabled) {
        const card = model.labModelId === undefined ? undefined : await catalogue.labModel(model.labModelId) ?? undefined;
        const metadata = resolveModelMetadata(provider, model, card);
        const entry = entriesOf(host).find(row => row.id === address)?.entry;
        return withMetadata(host, {
          ...modelOfferingOf({ ...metadata, model, deprecated: card?.expiresOn !== undefined && new Date().toISOString().slice(0, 10) > card.expiresOn }, entry, card),
          resolutionError: resolved.message,
        });
      }
    }
    const code = resolved.code as keyof typeof LOOKUP_CLASSES;
    const refusal = Object.hasOwn(LOOKUP_CLASSES, code) ? LOOKUP_CLASSES[code] : SessionRefused;
    throw new refusal(resolved.code, resolved.message);
  }
  return withMetadata(host, offeringOf(
    resolved,
    entriesOf(host).find((row) => row.entry.providerModel.providerId === resolved.model.providerId && row.entry.providerModel.id === resolved.model.id)?.entry,
  ));
}

/** A provider-wide refresh never exposes another model's metadata on a single offering. */
function withMetadata(host: IHost, offering: ModelOffering): ModelOffering {
  const state = host.client.catalogue.metadataStatus?.(offering.providerId);
  return state === undefined ? offering : {
    ...offering,
    metadataRefresh: { ...state, data: state.data.filter(row => row.providerId === offering.providerId && row.modelId === offering.modelId) },
  };
}

/** Turns, tokens and cost over the sessions the caller may view, grouped as asked. */
export async function getUsageReport(host: IHost, input: UsageReportInput): Promise<UsageReportOutput> {
  return await host.withEnv((env) => usageReport(env, input));
}

/** The turns not ended, by state, over the sessions the caller may view. */
export async function getActiveTurns(host: IHost, input: CountActiveTurnsInput): Promise<CountActiveTurnsOutput> {
  return await host.withEnv((env) => countActiveTurns(env, input));
}

/** The calls one turn made, each with its usage and composition. */
export async function getTurnCalls(host: IHost, input: ListTurnCallsInput): Promise<Awaited<ReturnType<typeof listTurnCalls>>> {
  return await host.withEnv((env) => listTurnCalls(env, input));
}

/** What one session has used; `session_not_found` when the caller may not view it. */
export async function getUsageOfSession(host: IHost, input: GetSessionUsageInput): Promise<Awaited<ReturnType<typeof getSessionUsage>>> {
  return await host.withEnv((env) => getSessionUsage(env, input));
}
