
import { systemClock } from "../Clock";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { aiCallError } from "../generation/Result";
import type { AiProviderModel, AiResolvedModel } from "./Cards";
import { isResolvedModel, resolveAddress } from "./Lookup";
import type { IAiCatalogue } from "./Lookup";

export type ModelProviderPreference = {
  readonly only?: readonly string[];
  readonly order?: readonly string[];
  readonly allow_fallbacks?: boolean;
};

export type ModelRequest = {
  readonly model: string;
  readonly provider?: ModelProviderPreference;
};

function refused(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

function candidates(links: readonly AiProviderModel[], preference: ModelProviderPreference | undefined): AiProviderModel[] {
  let list = [...links];
  if (preference?.only !== undefined) {
    const only = new Set(preference.only);
    list = list.filter((link) => only.has(link.providerId));
  }
  const order = preference?.order ?? [];
  if (preference?.allow_fallbacks === false && order.length > 0) {
    list = list.filter((link) => order.includes(link.providerId));
  }
  const rank = (link: AiProviderModel): number => {
    const position = order.indexOf(link.providerId);
    return position < 0 ? order.length : position;
  };
  return list.sort((a, b) => rank(a) - rank(b));
}

export async function resolveModelRequest(
  catalogue: IAiCatalogue,
  request: ModelRequest,
  now: Date = systemClock.now(),
): Promise<AiResolvedModel | AiCallError> {
  const card = await catalogue.labModel(request.model);
  if (card === null) {
    if (request.model.includes(":")) {
      return resolveAddress(catalogue, request.model, now);
    }
    return refused("unknown_model", `no model '${request.model}' in the catalogue`);
  }
  const links = await catalogue.linksOf(card.id);
  if (links.length === 0) {
    return refused("unknown_model", `no provider serves '${card.id}'`);
  }
  const wanted = candidates(links, request.provider);
  if (wanted.length === 0) {
    return refused(
      "unknown_provider",
      `none of [${(request.provider?.only ?? request.provider?.order ?? []).join(", ")}] serves '${card.id}'`,
    );
  }
  let first: AiCallError | undefined;
  for (const link of wanted) {
    const result = await resolveAddress(catalogue, link, now);
    if (isResolvedModel(result)) {
      return result;
    }
    first ??= result;
  }
  return first!;
}
