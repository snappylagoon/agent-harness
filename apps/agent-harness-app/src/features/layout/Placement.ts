import { PanePlacement } from "@agent-harness/protocol/PanePlacement";

import { Axis, MAX_CHAT_PANES, NEW_GROUP_AXIS, PaneKind } from "./Constants";
import { activeGroup, focusPane, groupOfPane, groupsOf, mapGroup, nextGroupId, normalize, pluginPaneId, splitAt } from "./Layout";
import type { DockGroup, LayoutDoc, PaneId, PaneRef } from "./Layout";

// Placing a new pane (D13.5), pure: beside (right of), below, as a tab of, or in a new group, relative to the focused group or to the group of a given
// pane. Same rules as the open functions: a pane that exists is only focused, the new pane is focused, the result goes through `normalize`, and a chat
// pane past the cap of 8 is refused (the same doc comes back).

const chatPaneCount = (doc: LayoutDoc): number => groupsOf(doc.dock).flatMap((group) => group.tabs).filter((id) => doc.panes[id]?.kind === PaneKind.Chat).length;

/** The group a placement is relative to: the group of `near` when that pane is in the doc, else the focused group. */
const referenceGroup = (doc: LayoutDoc, near: PaneId | undefined): DockGroup => (near === undefined ? undefined : groupOfPane(doc, near)) ?? activeGroup(doc);

const axisOf = (placement: PanePlacement): Axis => {
  switch (placement) {
    case PanePlacement.Below:
      return Axis.Column;
    case PanePlacement.NewGroup:
      return NEW_GROUP_AXIS;
    default:
      return Axis.Row;
  }
};

/** Open the pane `id` as `placement` says. `near` names the pane to place it against (default: the focused one). Placed with the pane focused; an existing pane is focused instead. */
export function placePane(doc: LayoutDoc, id: PaneId, ref: PaneRef, placement: PanePlacement, near?: PaneId): LayoutDoc {
  if (doc.panes[id] !== undefined) {
    return focusPane(doc, id);
  }
  if (ref.kind === PaneKind.Chat && chatPaneCount(doc) >= MAX_CHAT_PANES) {
    return doc;
  }
  const target = referenceGroup(doc, near);
  const panes = { ...doc.panes, [id]: ref };
  if (placement === PanePlacement.Tab) {
    return normalize({ ...doc, panes, dock: mapGroup(doc.dock, target.id, (group) => ({ ...group, tabs: [...group.tabs, id], active: id })), active: id });
  }
  const added: DockGroup = { type: "group", id: nextGroupId(doc.dock), tabs: [id], active: id };
  return normalize({ ...doc, panes, dock: splitAt(doc.dock, target.id, axisOf(placement), added), active: id });
}

/** The placement a value names, or null for anything that is not in the closed list (an unknown string from a plugin or a saved card). */
export const parsePlacement = (value: unknown): PanePlacement | null => (Object.values(PanePlacement) as unknown[]).includes(value) ? (value as PanePlacement) : null;

/** The pane of an `app.pane` entry placed as `placement` says (one pane per entry: an open one is focused instead), against `near` or the focused group. */
export const placePluginPane = (doc: LayoutDoc, entryId: string, placement: PanePlacement, title?: string, near?: PaneId): LayoutDoc =>
  placePane(doc, pluginPaneId(entryId), { kind: PaneKind.Plugin, pluginEntry: entryId, ...(title === undefined ? {} : { title }) }, placement, near);
