import { PanePlacement } from "@agent-harness/protocol/PanePlacement";

import { Axis, NEW_GROUP_AXIS, PaneKind } from "./Constants";
import type { DockGroup, LayoutDoc, PaneId, PaneRef } from "./Layout";
import { activeGroup, focusPane, groupOfPane, mapGroup, nextGroupId, normalize, pluginPaneId, splitAt } from "./Layout";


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

export function placePane(doc: LayoutDoc, id: PaneId, ref: PaneRef, placement: PanePlacement, near?: PaneId): LayoutDoc {
  if (doc.panes[id] !== undefined) {
    return focusPane(doc, id);
  }
  const target = referenceGroup(doc, near);
  const panes = { ...doc.panes, [id]: ref };
  if (placement === PanePlacement.Tab) {
    return normalize({ ...doc, panes, dock: mapGroup(doc.dock, target.id, (group) => ({ ...group, tabs: [...group.tabs, id], active: id })), active: id });
  }
  const added: DockGroup = { type: "group", id: nextGroupId(doc.dock), tabs: [id], active: id };
  return normalize({ ...doc, panes, dock: splitAt(doc.dock, target.id, axisOf(placement), added), active: id });
}

export const parsePlacement = (value: unknown): PanePlacement | null => (Object.values(PanePlacement) as unknown[]).includes(value) ? (value as PanePlacement) : null;

export const placePluginPane = (doc: LayoutDoc, entryId: string, placement: PanePlacement, title?: string, near?: PaneId): LayoutDoc =>
  placePane(doc, pluginPaneId(entryId), { kind: PaneKind.Plugin, pluginEntry: entryId, ...(title === undefined ? {} : { title }) }, placement, near);
