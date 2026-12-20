
export const RowStateKind = { Rest: "rest", Hover: "hover", Focus: "focus", Menu: "menu", Dialog: "dialog" } as const;
export type RowStateKind = (typeof RowStateKind)[keyof typeof RowStateKind];

export type RowState =
  | { readonly kind: typeof RowStateKind.Rest }
  | { readonly kind: typeof RowStateKind.Hover }
  | { readonly kind: typeof RowStateKind.Focus }
  | { readonly kind: typeof RowStateKind.Dialog }
  | { readonly kind: typeof RowStateKind.Menu; readonly back: typeof RowStateKind.Rest | typeof RowStateKind.Hover | typeof RowStateKind.Focus };

export const RowEventKind = {
  PointerEnter: "pointerEnter",
  PointerLeave: "pointerLeave",
  KeyboardFocus: "keyboardFocus",
  FocusLeave: "focusLeave",
  MenuOpen: "menuOpen",
  MenuClose: "menuClose",
  DialogOpen: "dialogOpen",
  DialogClose: "dialogClose",
  ProjectLost: "projectLost",
} as const;
export type RowEvent = { readonly kind: (typeof RowEventKind)[keyof typeof RowEventKind] };

export const REST: RowState = { kind: RowStateKind.Rest };
const HOVER: RowState = { kind: RowStateKind.Hover };
const FOCUS: RowState = { kind: RowStateKind.Focus };
const DIALOG: RowState = { kind: RowStateKind.Dialog };

export function reduceRow(state: RowState, event: RowEvent): RowState {
  switch (event.kind) {
    case RowEventKind.ProjectLost:
      return REST;
    case RowEventKind.DialogOpen:
      return DIALOG;
    case RowEventKind.DialogClose:
      return state.kind === RowStateKind.Dialog ? REST : state;
    case RowEventKind.PointerEnter:
      return state.kind === RowStateKind.Dialog ? state : state.kind === RowStateKind.Menu ? { kind: RowStateKind.Menu, back: RowStateKind.Hover } : HOVER;
    case RowEventKind.PointerLeave:
      return state.kind === RowStateKind.Dialog ? state : state.kind === RowStateKind.Menu ? (state.back === RowStateKind.Focus ? state : { kind: RowStateKind.Menu, back: RowStateKind.Rest }) : state.kind === RowStateKind.Hover ? REST : state;
    case RowEventKind.KeyboardFocus:
      return state.kind === RowStateKind.Dialog ? state : state.kind === RowStateKind.Rest ? FOCUS : state.kind === RowStateKind.Menu && state.back === RowStateKind.Rest ? { kind: RowStateKind.Menu, back: RowStateKind.Focus } : state;
    case RowEventKind.FocusLeave:
      return state.kind === RowStateKind.Focus ? REST : state;
    case RowEventKind.MenuOpen:
      return state.kind === RowStateKind.Menu || state.kind === RowStateKind.Dialog ? state : { kind: RowStateKind.Menu, back: state.kind === RowStateKind.Hover || state.kind === RowStateKind.Focus ? state.kind : RowStateKind.Rest };
    case RowEventKind.MenuClose:
      return state.kind === RowStateKind.Menu ? (state.back === RowStateKind.Hover ? HOVER : state.back === RowStateKind.Focus ? FOCUS : REST) : state;
  }
}

export const rowRevealed = (state: RowState): boolean =>
  state.kind !== RowStateKind.Rest;

export const settingsRevealed = (state: RowState, hasProject: boolean): boolean => hasProject && rowRevealed(state);
