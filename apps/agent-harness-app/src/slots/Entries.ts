import { useMemo } from "react";

import { isReplaceablePane } from "../features/layout/Constants";
import { useSlot } from "./Slot";
import { UiSlot } from "./Slots";
import type { AnyContribution, Contribution, SlotContexts } from "./Slots";

// What the surfaces that host contract 4's slots read from the registry (the right column, the floating layer, the composer): the entries of
// the slot in order, and the few facts a surface needs about an entry. The registry already applies `when`, `hidden`, `replaces`, `after`
// and `priority`; a surface only draws what it is handed, each entry inside `SlotEntry` (its own boundary).

/** The entries of the right sidebar, in order. */
export const useSidebarEntries = (ctx: SlotContexts[typeof UiSlot.AppSidebarRight]): readonly Contribution<typeof UiSlot.AppSidebarRight>[] => useSlot(UiSlot.AppSidebarRight, ctx);

/** The plugin pane kinds the dock offers (`app.pane`), in order. */
export const usePaneEntries = (ctx: SlotContexts[typeof UiSlot.AppPane] = {}): readonly Contribution<typeof UiSlot.AppPane>[] => useSlot(UiSlot.AppPane, ctx);

type PaneEntry = Contribution<typeof UiSlot.AppPane>;

/** Which plugin pane draws each replaced built-in kind, and the entries that lost to another one (shown in Extensions). */
export type PaneReplacements = {
  readonly winners: ReadonlyMap<string, PaneEntry>;
  readonly ignored: readonly { readonly entry: PaneEntry; readonly kind: string; readonly winner: PaneEntry }[];
};

/**
 * The pane entries that replace a built-in kind (`replaces`), one winner per kind. The rule is deterministic: the entries come in the registry's order
 * (their `order`, then their id), the first wins and the others are ignored. A kind a plugin may not replace is not honoured here either.
 */
export function paneReplacementsOf(entries: readonly PaneEntry[]): PaneReplacements {
  const winners = new Map<string, PaneEntry>();
  const ignored: { entry: PaneEntry; kind: string; winner: PaneEntry }[] = [];
  for (const entry of entries) {
    const kind = entry.replaces;
    if (entry.source !== "plugin" || kind === undefined || !isReplaceablePane(kind as never)) {
      continue;
    }
    const winner = winners.get(kind);
    if (winner === undefined) {
      winners.set(kind, entry);
    } else {
      ignored.push({ entry, kind, winner });
    }
  }
  return { winners, ignored };
}

/** The replacements now in force (none in safe mode or with the plugin off: the registry holds no entry then). */
export function usePaneReplacements(): PaneReplacements {
  const entries = usePaneEntries();
  return useMemo(() => paneReplacementsOf(entries), [entries]);
}

/** The entries of the floating layer, in order. */
export const useFloatingEntries = (ctx: SlotContexts[typeof UiSlot.AppFloating]): readonly Contribution<typeof UiSlot.AppFloating>[] => useSlot(UiSlot.AppFloating, ctx);

/** The entry the composer slot shows in place of the built-in, or null when the built-in stays (the slot's one winner, a plugin's only when the built-in allows it). */
export function useComposerReplacement(ctx: SlotContexts[typeof UiSlot.ChatComposer]): Contribution<typeof UiSlot.ChatComposer> | null {
  return useSlot(UiSlot.ChatComposer, ctx).find((entry) => entry.source === "plugin") ?? null;
}

/** Where a floating entry first opens: its own `default_position`, or null (the surface stacks it). */
export const entryDefaultPosition = (entry: Pick<AnyContribution, "defaultPosition">): { readonly x: number; readonly y: number } | null => entry.defaultPosition ?? null;

/** The width of a floating entry's window, or null for the surface's own. */
export const entryWidth = (entry: Pick<AnyContribution, "width">): number | null => entry.width ?? null;
