import { REPLACEABLE_PANES } from "../../slots/Mirror.generated";


export const PaneKind = { Chat: "chat", Tasks: "tasks", Terminal: "terminal", Browser: "browser", Changes: "changes", File: "file", Plugin: "plugin" } as const;
export type PaneKind = (typeof PaneKind)[keyof typeof PaneKind];

export const LayoutScopeKind = { Project: "project", Global: "global", Domain: "domain" } as const;
export type LayoutScopeKind = (typeof LayoutScopeKind)[keyof typeof LayoutScopeKind];

export const Axis = { Row: "row", Column: "column" } as const;
export type Axis = (typeof Axis)[keyof typeof Axis];

export const Direction = { Left: "left", Right: "right", Up: "up", Down: "down" } as const;
export type Direction = (typeof Direction)[keyof typeof Direction];

export const LayoutPreset = {
  EvenHorizontal: "even_horizontal",
  EvenVertical: "even_vertical",
  MainVertical: "main_vertical",
  MainHorizontal: "main_horizontal",
  Tiled: "tiled",
} as const;
export type LayoutPreset = (typeof LayoutPreset)[keyof typeof LayoutPreset];

export const PRESET_ORDER: readonly LayoutPreset[] = [LayoutPreset.EvenHorizontal, LayoutPreset.EvenVertical, LayoutPreset.MainVertical, LayoutPreset.MainHorizontal, LayoutPreset.Tiled];

export const MAIN_SHARE = 0.6;
export const MIN_SHARE = 0.1;
export const RESIZE_STEP = 0.05;

export const EqualizeScope = { Focused: "focused", All: "all" } as const;
export type EqualizeScope = (typeof EqualizeScope)[keyof typeof EqualizeScope];

export const LAYOUT_OWNER = "app";
export const LAST_CHAT_KEY = "dock.last";
export const LAYOUT_VERSION = 1;
export const LAYOUT_MAX_CHARS = 200_000;
export const LAYOUT_WRITE_DELAY_MS = 500;
export const MAX_CLOSED_TABS = 20;

export const layoutKey = (kind: LayoutScopeKind, id: string, sessionId?: string): string => {
  if (sessionId !== undefined) return `dock.session.${encodeURIComponent(JSON.stringify([kind, id, sessionId]))}`;
  if (kind === LayoutScopeKind.Global) return "dock.global";
  return `dock.${kind}.${id}`;
};

const kinds: readonly string[] = Object.values(PaneKind);
export const isPaneKind = (value: unknown): value is PaneKind => typeof value === "string" && kinds.includes(value);

export const isReplaceablePane = (kind: PaneKind): boolean => REPLACEABLE_PANES.includes(kind);

export const MAX_CHAT_PANES = 8;

export const PANE_STATE_MAX_CHARS = 64_000;
export const PANE_TITLE_MAX_CHARS = 60;
export const OPEN_PLUGIN_PANE_LABEL = "Open plugin pane";

export const SESSION_DRAG_MIME = "application/x-agent-harness-session";

export const LayoutCommand = {
  PresetEvenHorizontal: "presetEvenHorizontal",
  PresetEvenVertical: "presetEvenVertical",
  PresetMainVertical: "presetMainVertical",
  PresetMainHorizontal: "presetMainHorizontal",
  PresetTiled: "presetTiled",
  NextPreset: "nextPreset",
  Equalize: "equalize",
  Rotate: "rotatePanes",
  SwapLeft: "swapLeft",
  SwapRight: "swapRight",
  SwapUp: "swapUp",
  SwapDown: "swapDown",
  GrowLeft: "growLeft",
  GrowRight: "growRight",
  GrowUp: "growUp",
  GrowDown: "growDown",
  ShrinkLeft: "shrinkLeft",
  ShrinkRight: "shrinkRight",
  ShrinkUp: "shrinkUp",
  ShrinkDown: "shrinkDown",
  BreakOut: "breakOut",
  JoinLeft: "joinLeft",
  JoinRight: "joinRight",
  JoinUp: "joinUp",
  JoinDown: "joinDown",
  FlipSplit: "flipSplit",
} as const;
export type LayoutCommand = (typeof LayoutCommand)[keyof typeof LayoutCommand];

export const DockCommand = {
  SplitRight: "splitRight",
  SplitDown: "splitDown",
  ClosePane: "closePane",
  ReopenClosedTab: "reopenClosedTab",
  FocusLeft: "focusLeft",
  FocusRight: "focusRight",
  FocusUp: "focusUp",
  FocusDown: "focusDown",
  FocusNext: "focusNext",
  ToggleMaximize: "toggleMaximize",
  OpenBrowser: "openBrowser",
  OpenChanges: "openChanges",
  JumpNextBlocked: "jumpNextBlocked",
  ShowNeedsYou: "showNeedsYou",
  NextPreset: LayoutCommand.NextPreset,
  Equalize: LayoutCommand.Equalize,
  Rotate: LayoutCommand.Rotate,
  SwapLeft: LayoutCommand.SwapLeft,
  SwapRight: LayoutCommand.SwapRight,
  SwapUp: LayoutCommand.SwapUp,
  SwapDown: LayoutCommand.SwapDown,
  GrowLeft: LayoutCommand.GrowLeft,
  GrowRight: LayoutCommand.GrowRight,
  GrowUp: LayoutCommand.GrowUp,
  GrowDown: LayoutCommand.GrowDown,
} as const;
export type DockCommand = (typeof DockCommand)[keyof typeof DockCommand];

export const PANE_URL_MAX_CHARS = 2000;

export const SAVED_LAYOUTS_MAX = 12;
export const SAVED_LAYOUT_NAME_MAX_CHARS = 40;
export const savedLayoutsKey = (kind: LayoutScopeKind, id: string): string => (kind === LayoutScopeKind.Global ? "dock.saved.global" : `dock.saved.${kind}.${id}`);

export const NEW_GROUP_AXIS: Axis = Axis.Row;

export const SlotLabel = { TopLeft: "tl", TopCentre: "tc", TopRight: "tr", MiddleLeft: "ml", Centre: "c", MiddleRight: "mr", BottomLeft: "bl", BottomCentre: "bc", BottomRight: "br" } as const;
export type SlotLabel = (typeof SlotLabel)[keyof typeof SlotLabel];
export const SLOT_GRID: readonly (readonly SlotLabel[])[] = [
  [SlotLabel.TopLeft, SlotLabel.TopCentre, SlotLabel.TopRight],
  [SlotLabel.MiddleLeft, SlotLabel.Centre, SlotLabel.MiddleRight],
  [SlotLabel.BottomLeft, SlotLabel.BottomCentre, SlotLabel.BottomRight],
];
