import type { ReactNode } from "react";

import { SlotEntry, useSlot, useSlotRegistry } from "./Slot";
import { UiSlot } from "./Slots";
import type { Place } from "./Narrow";
import type { Contribution, NavSlotContext } from "./Slots";


export function useReplacedNavIds(ctx: NavSlotContext): ReadonlySet<string> {
  const registry = useSlotRegistry();
  useSlot(UiSlot.AppNavItem, ctx);
  return registry.replaced(UiSlot.AppNavItem, { route: ctx.route ?? null });
}

export function useNavGroups(ctx: NavSlotContext): Readonly<Record<Place | "after", readonly Contribution<typeof UiSlot.AppNavItem>[]>> {
  const all = useSlot(UiSlot.AppNavItem, ctx);
  const plugin = all.filter((entry) => entry.source === "plugin" && entry.hidden !== true);
  return {
    start: plugin.filter((entry) => entry.place === "start"),
    after: plugin.filter((entry) => entry.place === undefined),
    end: plugin.filter((entry) => entry.place === "end"),
    options: plugin.filter((entry) => entry.place === "options"),
  };
}

export function NavItems({ items, ctx, from, count }: { items: readonly Contribution<typeof UiSlot.AppNavItem>[]; ctx: NavSlotContext; from: number; count: number }): ReactNode {
  return items.map((entry, index) => <SlotEntry key={entry.id} entry={entry} ctx={ctx} position={{ index: from + index, count }} />);
}
