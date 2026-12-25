import { assertNever } from "@agent-harness/client-sdk";


export type SelectionPoint = { readonly x: number; readonly y: number };

export type SelectionRange = {
  readonly from: number;
  readonly to: number;
  readonly text: string;
};

export const SelectionMenuKind = {
  Closed: "closed",
  MenuOpen: "menu_open",
  CreatingPrompt: "creating_prompt",
  CreatingSkill: "creating_skill",
} as const;
export type SelectionMenuKind = (typeof SelectionMenuKind)[keyof typeof SelectionMenuKind];

export type SelectionMenuState =
  | { readonly kind: typeof SelectionMenuKind.Closed }
  | { readonly kind: typeof SelectionMenuKind.MenuOpen; readonly point: SelectionPoint; readonly selection: SelectionRange }
  | { readonly kind: typeof SelectionMenuKind.CreatingPrompt; readonly initialBody: string }
  | { readonly kind: typeof SelectionMenuKind.CreatingSkill; readonly initialBody: string };

export const SELECTION_MENU_CLOSED: SelectionMenuState = { kind: SelectionMenuKind.Closed };

export const SelectionCreateTarget = {
  Prompt: "prompt",
  Skill: "skill",
} as const;
export type SelectionCreateTarget = (typeof SelectionCreateTarget)[keyof typeof SelectionCreateTarget];

export const SelectionMenuEventType = {
  Opened: "opened",
  MenuClosed: "menu_closed",
  CreateChosen: "create_chosen",
  DialogClosed: "dialog_closed",
  Reset: "reset",
} as const;
export type SelectionMenuEventType = (typeof SelectionMenuEventType)[keyof typeof SelectionMenuEventType];

export type SelectionMenuEvent =
  | { readonly type: typeof SelectionMenuEventType.Opened; readonly point: SelectionPoint; readonly selection: SelectionRange }
  | { readonly type: typeof SelectionMenuEventType.MenuClosed }
  | { readonly type: typeof SelectionMenuEventType.CreateChosen; readonly target: SelectionCreateTarget }
  | { readonly type: typeof SelectionMenuEventType.DialogClosed; readonly kind: typeof SelectionMenuKind.CreatingPrompt | typeof SelectionMenuKind.CreatingSkill }
  | { readonly type: typeof SelectionMenuEventType.Reset };

export type SelectionMenuAvailability = {
  readonly canUndo: boolean;
  readonly canCut: boolean;
  readonly canCopy: boolean;
  readonly canPaste: boolean;
  readonly canSelectAll: boolean;
  readonly canCreateFromSelection: boolean;
};

export function hasNonEmptySelection(selection: SelectionRange): boolean {
  return selection.text.trim() !== "";
}

export function selectionMenuAvailability(selection: SelectionRange, draft: string, readOnly: boolean): SelectionMenuAvailability {
  const hasSelection = selection.from < selection.to && selection.text.length > 0;
  return {
    canUndo: !readOnly,
    canCut: !readOnly && hasSelection,
    canCopy: hasSelection,
    canPaste: !readOnly,
    canSelectAll: draft.length > 0,
    canCreateFromSelection: hasNonEmptySelection(selection),
  };
}

export function reduceSelectionMenu(state: SelectionMenuState, event: SelectionMenuEvent): SelectionMenuState {
  switch (event.type) {
    case SelectionMenuEventType.Opened:
      return state.kind === SelectionMenuKind.CreatingPrompt || state.kind === SelectionMenuKind.CreatingSkill
        ? state
        : { kind: SelectionMenuKind.MenuOpen, point: event.point, selection: event.selection };
    case SelectionMenuEventType.MenuClosed:
      return state.kind === SelectionMenuKind.MenuOpen ? SELECTION_MENU_CLOSED : state;
    case SelectionMenuEventType.CreateChosen: {
      if (state.kind !== SelectionMenuKind.MenuOpen || !hasNonEmptySelection(state.selection)) {
        return state;
      }
      switch (event.target) {
        case SelectionCreateTarget.Prompt:
          return { kind: SelectionMenuKind.CreatingPrompt, initialBody: state.selection.text };
        case SelectionCreateTarget.Skill:
          return { kind: SelectionMenuKind.CreatingSkill, initialBody: state.selection.text };
        default:
          return assertNever(event.target, "selection create target");
      }
    }
    case SelectionMenuEventType.DialogClosed:
      return state.kind === event.kind ? SELECTION_MENU_CLOSED : state;
    case SelectionMenuEventType.Reset:
      return SELECTION_MENU_CLOSED;
    default:
      return assertNever(event, "selection menu event");
  }
}
