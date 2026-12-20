import { Direction, EqualizeScope, LayoutCommand, LayoutPreset, RESIZE_STEP } from "./Constants";
import { groupsOf } from "./Layout";
import type { LayoutDoc } from "./Layout";
import { flipSplit, joinPane, movePaneToNewGroup, rotateGroups, swapPanes } from "./PaneMoves";
import { PRESET_LABELS, applyPreset, equalize, nextPreset, resizeFocused } from "./Presets";


export type LayoutCommandDef = { readonly id: LayoutCommand; readonly label: string; readonly run: (doc: LayoutDoc) => LayoutDoc };

export const ONE_GROUP_REASON = "Open a second pane to arrange";
export const SINGLE_TAB_REASON = "Needs a group with two or more tabs";

const SIDES = [
  { name: "left", direction: Direction.Left, join: "on its left", swap: LayoutCommand.SwapLeft, grow: LayoutCommand.GrowLeft, shrink: LayoutCommand.ShrinkLeft, joinId: LayoutCommand.JoinLeft },
  { name: "right", direction: Direction.Right, join: "on its right", swap: LayoutCommand.SwapRight, grow: LayoutCommand.GrowRight, shrink: LayoutCommand.ShrinkRight, joinId: LayoutCommand.JoinRight },
  { name: "up", direction: Direction.Up, join: "above it", swap: LayoutCommand.SwapUp, grow: LayoutCommand.GrowUp, shrink: LayoutCommand.ShrinkUp, joinId: LayoutCommand.JoinUp },
  { name: "down", direction: Direction.Down, join: "below it", swap: LayoutCommand.SwapDown, grow: LayoutCommand.GrowDown, shrink: LayoutCommand.ShrinkDown, joinId: LayoutCommand.JoinDown },
] as const;

const PRESET_COMMANDS: readonly (readonly [LayoutCommand, LayoutPreset])[] = [
  [LayoutCommand.PresetEvenHorizontal, LayoutPreset.EvenHorizontal],
  [LayoutCommand.PresetEvenVertical, LayoutPreset.EvenVertical],
  [LayoutCommand.PresetMainVertical, LayoutPreset.MainVertical],
  [LayoutCommand.PresetMainHorizontal, LayoutPreset.MainHorizontal],
  [LayoutCommand.PresetTiled, LayoutPreset.Tiled],
];

export const currentPreset = (doc: LayoutDoc): LayoutPreset | null => PRESET_COMMANDS.map(([, preset]) => preset).find((preset) => applyPreset(doc, preset) === doc) ?? null;

const focusedId = (doc: LayoutDoc): string | null => doc.active;

export const LAYOUT_COMMANDS: readonly LayoutCommandDef[] = [
  ...PRESET_COMMANDS.map(([id, preset]): LayoutCommandDef => ({ id, label: PRESET_LABELS[preset], run: (doc) => applyPreset(doc, preset) })),
  { id: LayoutCommand.NextPreset, label: "Layout: next preset", run: (doc) => applyPreset(doc, nextPreset(currentPreset(doc))) },
  { id: LayoutCommand.Equalize, label: "Layout: equalise panes", run: (doc) => equalize(doc, EqualizeScope.All) },
  { id: LayoutCommand.Rotate, label: "Pane: rotate", run: (doc) => rotateGroups(doc, 1) },
  ...SIDES.map((side): LayoutCommandDef => ({ id: side.swap, label: `Pane: swap ${side.name}`, run: (doc) => swapPanes(doc, side.direction) })),
  ...SIDES.map((side): LayoutCommandDef => ({ id: side.grow, label: `Pane: grow ${side.name}`, run: (doc) => resizeFocused(doc, side.direction, RESIZE_STEP) })),
  ...SIDES.map((side): LayoutCommandDef => ({ id: side.shrink, label: `Pane: shrink ${side.name}`, run: (doc) => resizeFocused(doc, side.direction, -RESIZE_STEP) })),
  { id: LayoutCommand.BreakOut, label: "Pane: break out to its own split", run: (doc) => (focusedId(doc) === null ? doc : movePaneToNewGroup(doc, doc.active as string, Direction.Right)) },
  ...SIDES.map((side): LayoutCommandDef => ({ id: side.joinId, label: `Pane: join the pane ${side.join}`, run: (doc) => (focusedId(doc) === null ? doc : joinPane(doc, doc.active as string, side.direction)) })),
  { id: LayoutCommand.FlipSplit, label: "Pane: flip split", run: flipSplit },
];

const BY_ID = new Map(LAYOUT_COMMANDS.map((def) => [def.id, def]));

export const isLayoutCommand = (id: string): id is LayoutCommand => BY_ID.has(id as LayoutCommand);
export const layoutLabel = (id: LayoutCommand): string => BY_ID.get(id)?.label ?? id;

export function layoutUnavailable(id: LayoutCommand, doc: LayoutDoc): string | null {
  if (groupsOf(doc.dock).length < 2) {
    return id === LayoutCommand.BreakOut ? SINGLE_TAB_REASON : ONE_GROUP_REASON;
  }
  return null;
}

export const layoutResult = (id: LayoutCommand, doc: LayoutDoc): LayoutDoc => BY_ID.get(id)?.run(doc) ?? doc;
