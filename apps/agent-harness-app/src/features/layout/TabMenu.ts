import { Direction } from "./Constants";
import type { LayoutDoc, PaneId } from "./Layout";
import { closeTab, groupOfPane, updatePaneRef } from "./Layout";
import { movePaneToNewGroup } from "./PaneMoves";
import { isProjectTasksPane } from "./ProjectTasksIdentity";


export const TabColor = { Blue: "blue", Purple: "purple", Pink: "pink", Red: "red", Orange: "orange", Yellow: "yellow", Green: "green" } as const;
export type TabColor = (typeof TabColor)[keyof typeof TabColor];
export const TAB_COLORS: readonly TabColor[] = Object.values(TabColor);
export const TAB_COLOR_PAINT: Record<TabColor, string> = { blue: "#3b82f6", purple: "#a855f7", pink: "#ec4899", red: "#ef4444", orange: "#f97316", yellow: "#eab308", green: "#22c55e" };
export const isTabColor = (value: unknown): value is TabColor => typeof value === "string" && (TAB_COLORS as readonly string[]).includes(value);

export const UNAVAILABLE_REASON = { NewWindow: "The app has one window", Terminal: "Not available yet", SingleTab: "Needs a group with two or more tabs", Pinned: "Unpin the tab to close it", NoOthers: "No other tab can be closed", Tasks: "The Tasks tab stays" } as const;

export const isPinned = (doc: LayoutDoc, id: PaneId): boolean => doc.panes[id]?.pinned === true || isProjectTasksPane(doc, id);

export const togglePinned = (doc: LayoutDoc, id: PaneId): LayoutDoc => {
  const ref = doc.panes[id];
  if (ref === undefined) return doc;
  const { pinned: _was, ...rest } = ref;
  return { ...doc, panes: { ...doc.panes, [id]: ref.pinned === true ? rest : { ...rest, pinned: true } } };
};

export const setTabColor = (doc: LayoutDoc, id: PaneId, color: TabColor | null): LayoutDoc => {
  const ref = doc.panes[id];
  if (ref === undefined) return doc;
  const { color: _was, ...rest } = ref;
  return { ...doc, panes: { ...doc.panes, [id]: color === null ? rest : { ...rest, color } } };
};

export const renameTab = (doc: LayoutDoc, id: PaneId, title: string): LayoutDoc => (title.trim() === "" ? doc : updatePaneRef(doc, id, { title: title.trim() }));

export const othersToClose = (doc: LayoutDoc, id: PaneId): PaneId[] => (groupOfPane(doc, id)?.tabs ?? []).filter((one) => one !== id && !isPinned(doc, one));

export const closeOthers = (doc: LayoutDoc, id: PaneId): LayoutDoc => othersToClose(doc, id).reduce((next, one) => closeTab(next, one), doc);

export type TabMenuModel = {
  readonly pinned: boolean;
  readonly color: TabColor | null;
  readonly split: string | null;
  readonly close: string | null;
  readonly closeOthers: string | null;
  readonly newWindow: string;
  readonly terminal: string;
};

export function tabMenuModel(doc: LayoutDoc, id: PaneId): TabMenuModel {
  const ref = doc.panes[id];
  const group = groupOfPane(doc, id);
  const color = ref?.color;
  return {
    pinned: ref?.pinned === true,
    color: isTabColor(color) ? color : null,
    split: group !== undefined && group.tabs.length > 1 ? null : UNAVAILABLE_REASON.SingleTab,
    close: isProjectTasksPane(doc, id) ? UNAVAILABLE_REASON.Tasks : ref?.pinned === true ? UNAVAILABLE_REASON.Pinned : null,
    closeOthers: othersToClose(doc, id).length > 0 ? null : UNAVAILABLE_REASON.NoOthers,
    newWindow: UNAVAILABLE_REASON.NewWindow,
    terminal: UNAVAILABLE_REASON.Terminal,
  };
}

export const SPLIT_DIRECTIONS: readonly (readonly [Direction, string])[] = [[Direction.Left, "Left"], [Direction.Right, "Right"], [Direction.Up, "Up"], [Direction.Down, "Down"]];
export const moveToSplit = (doc: LayoutDoc, id: PaneId, direction: Direction): LayoutDoc => movePaneToNewGroup(doc, id, direction);
