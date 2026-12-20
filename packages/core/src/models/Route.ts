
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { aiCallError } from "../generation/Result";
import { AiErrorCode } from "../ErrorCodes";
import type { AiProviderModel, AiResolvedModel } from "./Cards";
import { isResolvedModel, resolveAddress } from "./Lookup";
import type { IAiCatalogue } from "./Lookup";

export type ProviderPreferences = {
  readonly only?: readonly string[];
  readonly order?: readonly string[];
  readonly ignore?: readonly string[];
  readonly allow_fallbacks?: boolean;
};

export type RouteRequest = {
  readonly model: string;
  readonly models?: readonly string[];
  readonly provider?: ProviderPreferences;
};

function noRoute(message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.NoRoute, message, retryable: false });
}

async function offeringsOf(catalogue: IAiCatalogue, name: string): Promise<(AiProviderModel | string)[]> {
  const links = await catalogue.linksOf(name);
  return links.length > 0 ? links : [name];
}

function allowed(providerId: string, preferences: ProviderPreferences): boolean {
  return (preferences.only === undefined || preferences.only.includes(providerId)) && !(preferences.ignore ?? []).includes(providerId);
}

function ordered<T>(items: readonly T[], providerOf: (item: T) => string, order: readonly string[] | undefined): T[] {
  if (order === undefined || order.length === 0) {
    return [...items];
  }
  const rank = (item: T): number => {
    const at = order.indexOf(providerOf(item));
    return at < 0 ? order.length : at;
  };
  return items.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index).map((entry) => entry.item);
}

export async function resolveRoutes(catalogue: IAiCatalogue, request: RouteRequest, now?: Date): Promise<AiResolvedModel[] | AiCallError> {
  const preferences = request.provider ?? {};
  const candidates: AiResolvedModel[] = [];
  for (const name of [request.model, ...(request.models ?? [])]) {
    const offerings = await offeringsOf(catalogue, name);
    const sorted = ordered(
      offerings,
      (offering) => (typeof offering === "string" ? offering.slice(0, Math.max(0, offering.indexOf(":"))) : offering.providerId),
      preferences.order,
    );
    for (const offering of sorted) {
      const resolved = await resolveAddress(catalogue, offering, now);
      if (isResolvedModel(resolved) && allowed(resolved.provider.id, preferences)) {
        candidates.push(resolved);
      }
    }
  }
  if (candidates.length === 0) {
    return noRoute(`no enabled offering of ${[request.model, ...(request.models ?? [])].map((name) => `'${name}'`).join(", ")} passes the provider preferences`);
  }
  return preferences.allow_fallbacks === false ? candidates.slice(0, 1) : candidates;
}
