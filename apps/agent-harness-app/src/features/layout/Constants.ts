import { REPLACEABLE_PANES } from "../../slots/Mirror.generated";

// The one home of the dock layout's fixed strings: the pane kinds (snake_case wire strings, as saved in the layout doc), the scope kinds, the axes,
// the directions, the state key and owner of the persisted doc, its version and its size cap. Import them; do not write the literal.

export const PaneKind = { Chat: "chat", Tasks: "tasks", Terminal: "terminal", Browser: "browser", Changes: "changes", File: "file", Plugin: "plugin" } as const;
export type PaneKind = (typeof PaneKind)[keyof typeof PaneKind];

export const LayoutScopeKind = { Project: "project", Global: "global" } as const;
export type LayoutScopeKind = (typeof LayoutScopeKind)[keyof typeof LayoutScopeKind];

/** The way a split lays out its children: side by side, or one above the other. */
export const Axis = { Row: "row", Column: "column" } as const;
export type Axis = (typeof Axis)[keyof typeof Axis];

export const Direction = { Left: "left", Right: "right", Up: "up", Down: "down" } as const;
export type Direction = (typeof Direction)[keyof typeof Direction];

/** The one-step arrangements of the groups (D13.1). Snake_case wire strings, in case a later step stores or sends one. */
export const LayoutPreset = {
  EvenHorizontal: "even_horizontal",
  EvenVertical: "even_vertical",
  MainVertical: "main_vertical",
  MainHorizontal: "main_horizontal",
  Tiled: "tiled",
} as const;
export type LayoutPreset = (typeof LayoutPreset)[keyof typeof LayoutPreset];

/** The presets in the order "next preset" cycles through them. */
export const PRESET_ORDER: readonly LayoutPreset[] = [LayoutPreset.EvenHorizontal, LayoutPreset.EvenVertical, LayoutPreset.MainVertical, LayoutPreset.MainHorizontal, LayoutPreset.Tiled];

/** The share of the main group in the two main presets. */
export const MAIN_SHARE = 0.6;
/** The smallest share a split child keeps when it is resized by keyboard (a preset with more than 10 groups shares equally and may go below it). */
export const MIN_SHARE = 0.1;
/** The share one keyboard resize moves. */
export const RESIZE_STEP = 0.05;

/** What `equalize` evens out: the split holding the focused group, or every split of the tree. */
export const EqualizeScope = { Focused: "focused", All: "all" } as const;
export type EqualizeScope = (typeof EqualizeScope)[keyof typeof EqualizeScope];

/** The owner of the layout state in `usePluginState` (`agh.plugin.app.dock.<scope>`). */
export const LAYOUT_OWNER = "app";
/** The state key of the address of the chat the app was left on (`dock.last`, owner `app`). */
export const LAST_CHAT_KEY = "dock.last";
export const LAYOUT_VERSION = 1;
/** A doc whose JSON is longer than this is not saved (it stays in memory); the saved layout is small by nature. */
export const LAYOUT_MAX_CHARS = 200_000;
/** The wait before a changed layout is written. */
export const LAYOUT_WRITE_DELAY_MS = 500;
export const MAX_CLOSED_TABS = 20;

/** The state key of a scope: `dock.global`, or `dock.project.<id>`. */
export const layoutKey = (kind: LayoutScopeKind, id: string): string => (kind === LayoutScopeKind.Global ? "dock.global" : `dock.${kind}.${id}`);

const kinds: readonly string[] = Object.values(PaneKind);
export const isPaneKind = (value: unknown): value is PaneKind => typeof value === "string" && kinds.includes(value);

/** Whether a plugin may replace the built-in component of this pane kind (`replaces` of an `app.pane` entry, contract 8; the closed list is the protocol's, through the generated mirror). */
export const isReplaceablePane = (kind: PaneKind): boolean => REPLACEABLE_PANES.includes(kind);

/** The most chat panes a layout shows at once; hidden panes past it are suspended (rendering stops, the session feed stays). */
export const MAX_CHAT_PANES = 8;

/** The most characters of JSON a plugin pane may keep as its state (`api.pane.state.set`): a larger value is refused. */
export const PANE_STATE_MAX_CHARS = 64_000;
/** The longest tab title a plugin pane may give itself (`api.pane.setTitle`). */
export const PANE_TITLE_MAX_CHARS = 60;
/** The palette label of a plugin pane, before its title: "Open plugin pane: <title>". */
export const OPEN_PLUGIN_PANE_LABEL = "Open plugin pane";

/** The drag data of a session row dragged from the sidebar onto the dock: the session id. */
export const SESSION_DRAG_MIME = "application/x-agent-harness-session";

/**
 * The layout commands of D13 (one home for their ids): the presets, the moves and the resize. The palette runs every one; the ones that `DockCommand` repeats also have a default chord.
 * Their labels are in `LayoutCommands.ts` (from the `Presets.ts` and `PaneMoves.ts` tables).
 */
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

/** The dock commands (one home for their ids): the ones with a default chord in `Keymap.ts`. */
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

/** The longest address a plugin that replaces the browser pane may set (`api.pane.setUrl`). */
export const PANE_URL_MAX_CHARS = 2000;

/** Named saved layouts (D13.4): at most this many per scope, each name at most this long. */
export const SAVED_LAYOUTS_MAX = 12;
export const SAVED_LAYOUT_NAME_MAX_CHARS = 40;
/** The state key of the saved layouts of a scope: `dock.saved.global`, or `dock.saved.project.<id>` (owner `LAYOUT_OWNER`). */
export const savedLayoutsKey = (kind: LayoutScopeKind, id: string): string => (kind === LayoutScopeKind.Global ? "dock.saved.global" : `dock.saved.${kind}.${id}`);

/** The direction of the split `new_group` makes (the default of `splitActive`: to the right). */
export const NEW_GROUP_AXIS: Axis = Axis.Row;

/** The nine derived slots of a layout (D13.5): top, middle, bottom by left, centre, right. Computed from the group rectangles, never saved. */
export const SlotLabel = { TopLeft: "tl", TopCentre: "tc", TopRight: "tr", MiddleLeft: "ml", Centre: "c", MiddleRight: "mr", BottomLeft: "bl", BottomCentre: "bc", BottomRight: "br" } as const;
export type SlotLabel = (typeof SlotLabel)[keyof typeof SlotLabel];
/** The slots in grid order: row by row, left to right. */
export const SLOT_GRID: readonly (readonly SlotLabel[])[] = [
  [SlotLabel.TopLeft, SlotLabel.TopCentre, SlotLabel.TopRight],
  [SlotLabel.MiddleLeft, SlotLabel.Centre, SlotLabel.MiddleRight],
  [SlotLabel.BottomLeft, SlotLabel.BottomCentre, SlotLabel.BottomRight],
];
