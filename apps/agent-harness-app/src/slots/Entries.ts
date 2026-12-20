import { useMemo } from "react";

import { isReplaceablePane } from "../features/layout/Constants";
import { useSlot } from "./Slot";
import { UiSlot } from "./Slots";
import type { AnyContribution, Contribution, SlotContexts } from "./Slots";


export const useSidebarEntries = (ctx: SlotContexts[typeof UiSlot.AppSidebarRight]): readonly Contribution<typeof UiSlot.AppSidebarRight>[] => useSlot(UiSlot.AppSidebarRight, ctx);

export const usePaneEntries = (ctx: SlotContexts[typeof UiSlot.AppPane] = {}): readonly Contribution<typeof UiSlot.AppPane>[] => useSlot(UiSlot.AppPane, ctx);

type PaneEntry = Contribution<typeof UiSlot.AppPane>;

export type PaneReplacements = {
  readonly winners: ReadonlyMap<string, PaneEntry>;
  readonly ignored: readonly { readonly entry: PaneEntry; readonly kind: string; readonly winner: PaneEntry }[];
};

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

export function usePaneReplacements(): PaneReplacements {
  const entries = usePaneEntries();
  return useMemo(() => paneReplacementsOf(entries), [entries]);
}

export const useFloatingEntries = (ctx: SlotContexts[typeof UiSlot.AppFloating]): readonly Contribution<typeof UiSlot.AppFloating>[] => useSlot(UiSlot.AppFloating, ctx);

export function useComposerReplacement(ctx: SlotContexts[typeof UiSlot.ChatComposer]): Contribution<typeof UiSlot.ChatComposer> | null {
  return useSlot(UiSlot.ChatComposer, ctx).find((entry) => entry.source === "plugin") ?? null;
}

export const entryDefaultPosition = (entry: Pick<AnyContribution, "defaultPosition">): { readonly x: number; readonly y: number } | null => entry.defaultPosition ?? null;

export const entryWidth = (entry: Pick<AnyContribution, "width">): number | null => entry.width ?? null;
