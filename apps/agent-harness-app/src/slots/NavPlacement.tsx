import type { ReactNode } from "react";

import { SlotEntry, useSlot, useSlotRegistry } from "./Slot";
import { UiSlot } from "./Slots";
import type { Place } from "./Narrow";
import type { Contribution, NavSlotContext } from "./Slots";

// How the nav bar draws the app's own buttons and a plugin's items together: a plugin entry with `hidden` and `replaces: "app/<route id>"` takes
// that built-in button out (never a protected one: the registry refuses), and `place` says the group an entry joins. Without a `place`, a plugin's
// item follows the Options menu, as before.

/** The ids of the built-in route buttons the plugins hide. The nav bar skips a route whose `app/<route id>` is here. */
export function useReplacedNavIds(ctx: NavSlotContext): ReadonlySet<string> {
  const registry = useSlotRegistry();
  useSlot(UiSlot.AppNavItem, ctx); // re-reads when the registry changes
  return registry.replaced(UiSlot.AppNavItem, { route: ctx.route ?? null });
}

/** The plugin items of the nav, grouped: `start` (before the Options button), `after` (no place: right after it), `end` (before the theme menu) and `options` (inside the menu). */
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

/** A group of nav items, each inside its own boundary, positioned from `from` of `count` (the tooltips align the first and last). */
export function NavItems({ items, ctx, from, count }: { items: readonly Contribution<typeof UiSlot.AppNavItem>[]; ctx: NavSlotContext; from: number; count: number }): ReactNode {
  return items.map((entry, index) => <SlotEntry key={entry.id} entry={entry} ctx={ctx} position={{ index: from + index, count }} />);
}
