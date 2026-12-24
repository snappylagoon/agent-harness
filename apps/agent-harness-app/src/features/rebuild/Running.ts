import { AttentionTier } from "@agent-harness/client-sdk";

/** How many sessions work or wait for the person: the swap stops their turns, so the dialog says how many. */
export function unfinishedTurns(items: readonly { readonly tier: AttentionTier }[]): number {
  return items.filter((item) => item.tier === AttentionTier.Working || item.tier === AttentionTier.NeedsInput).length;
}
