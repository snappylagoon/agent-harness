/**
 * Routing: the OpenRouter way of saying which model and which provider, resolved through the links catalogue. `model` is the
 * card id (`vendor/slug`) and `provider` says which of its offerings may answer, in what order; `models` is the fallback list
 * (further cards, tried after every offering of the first). The `<provider>:<model>` address stays as shorthand for one link.
 *
 * Pure over the catalogue port: it answers the ordered candidates and never calls one. A transport tries them in order, going
 * past a candidate only while `allow_fallbacks` is true (the first candidate is the only one otherwise).
 */

import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { aiCallError } from "../generation/Result";
import { AiErrorCode } from "../ErrorCodes";
import type { AiProviderModel, AiResolvedModel } from "./Cards";
import { isResolvedModel, resolveAddress } from "./Lookup";
import type { IAiCatalogue } from "./Lookup";

/** The provider preferences of a request (the spec's `provider` object, the part the catalogue can honour). Provider ids are the slugs. */
export type ProviderPreferences = {
  /** Only these providers may answer. */
  readonly only?: readonly string[];
  /** These providers first, in this order; the others follow in catalogue order. */
  readonly order?: readonly string[];
  /** These providers never answer. */
  readonly ignore?: readonly string[];
  /** Default true. False: the first candidate is the only one. */
  readonly allow_fallbacks?: boolean;
};

export type RouteRequest = {
  /** A card id (`vendor/slug`) or a `<provider>:<model>` address. */
  readonly model: string;
  /** Further cards, tried after every offering of `model`. */
  readonly models?: readonly string[];
  readonly provider?: ProviderPreferences;
};

function noRoute(message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.NoRoute, message, retryable: false });
}

/** The offerings of one name: a card's links, or the one link an address names. */
async function offeringsOf(catalogue: IAiCatalogue, name: string): Promise<(AiProviderModel | string)[]> {
  const links = await catalogue.linksOf(name);
  return links.length > 0 ? links : [name];
}

function allowed(providerId: string, preferences: ProviderPreferences): boolean {
  return (preferences.only === undefined || preferences.only.includes(providerId)) && !(preferences.ignore ?? []).includes(providerId);
}

/** Stable: the providers of `order` first, in that order; the rest keep their place. */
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

/**
 * The resolved offerings that may answer `request`, best first: the first card's, then each fallback card's, each by the
 * preferences. An offering that does not resolve (disabled, unknown settings) is left out. With `allow_fallbacks: false` only
 * the first candidate remains. An empty answer is the `no_route` error naming what was asked.
 */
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
