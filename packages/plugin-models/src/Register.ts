import type { Context } from "@agent-harness/kernel";

import { enabledProviderModels, type AiProvider, type ModelFiles } from "@agent-harness/core";
import { modelAddress, modelEntry } from "./Entry";

/** One `models` entry per enabled offering of `files`, keyed by its address and carrying its key, lab, lab model and pricing; returns the removals, one per entry. */
export function registerModels(ctx: Context, files: ModelFiles): (() => void)[] {
  const removes: (() => void)[] = [];
  const cards = new Map(files.labModels.map((card) => [card.id, card]));
  const labs = new Map(files.labs.map((lab) => [lab.id, lab]));
  const providers = new Map(files.providers.map((provider) => [provider.id, provider]));
  for (const model of enabledProviderModels(files)) {
    const labModel = model.labModelId === undefined ? undefined : cards.get(model.labModelId);
    const lab = labModel === undefined ? undefined : labs.get(labModel.labId);
    const remove = ctx.models.register(
      modelAddress(model),
      modelEntry(model, {
        ...(providers.has(model.providerId) ? { provider: providers.get(model.providerId) as AiProvider } : {}),
        ...(lab === undefined ? {} : { lab }),
        ...(labModel === undefined ? {} : { labModel }),
      }),
      ctx,
    );
    removes.push(remove);
  }
  return removes;
}
