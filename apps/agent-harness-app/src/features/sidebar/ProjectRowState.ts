// The state machine of a sidebar row that reveals a trailing button on hover (the project selector's Settings button, a session row's More options
// button; `RowReveal.ts` is the hook that runs it). One named union, one reducer; the row's `data-reveal` attribute is derived from it, so the
// row's slide and the button's fade run from the same state.
//
//   state  | PointerEnter | PointerLeave | KeyboardFocus | FocusLeave | MenuOpen | MenuClose    | DialogOpen | DialogClose | ProjectLost
//   -------+--------------+--------------+---------------+------------+----------+--------------+------------+-------------+------------
//   rest   | hover        | rest         | focus         | rest       | menu     | rest         | dialog     | rest        | rest
//   hover  | hover        | rest         | hover         | hover      | menu     | hover        | dialog     | rest        | rest
//   focus  | hover        | focus        | focus         | rest       | menu     | rest         | dialog     | rest        | rest
//   menu   | menu, back=hover | menu, back=rest (focus keeps back=focus) | menu, back=focus if it was rest | menu | menu | its `back` | dialog | rest | rest
//   dialog | dialog       | dialog       | dialog        | dialog     | dialog   | dialog       | dialog     | rest        | rest
//
// A dialog (the project's Settings) opened from the trailing button covers the row: no pointer event reaches it while it is open, so the pointer's
// last position is unknown when it closes. A closed dialog therefore always goes back to rest, and the next pointer entry (or keyboard focus) reveals again.
//
// Why the old button stuck: it was shown by CSS `group-focus-within`, and closing the menu without a choice gives focus back to the trigger, so
// the row was "focused" for good. Now only keyboard focus (`:focus-visible`) reveals, and closing the menu always goes back to rest or hover.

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
      // Keyboard focus coming back to the trigger while its menu is open (the pointer is gone) is kept for the close.
      return state.kind === RowStateKind.Dialog ? state : state.kind === RowStateKind.Rest ? FOCUS : state.kind === RowStateKind.Menu && state.back === RowStateKind.Rest ? { kind: RowStateKind.Menu, back: RowStateKind.Focus } : state;
    case RowEventKind.FocusLeave:
      return state.kind === RowStateKind.Focus ? REST : state;
    case RowEventKind.MenuOpen:
      return state.kind === RowStateKind.Menu || state.kind === RowStateKind.Dialog ? state : { kind: RowStateKind.Menu, back: state.kind === RowStateKind.Hover || state.kind === RowStateKind.Focus ? state.kind : RowStateKind.Rest };
    case RowEventKind.MenuClose:
      return state.kind === RowStateKind.Menu ? (state.back === RowStateKind.Hover ? HOVER : state.back === RowStateKind.Focus ? FOCUS : REST) : state;
  }
}

/** Whether the trailing button is available: the pointer or the keyboard is on the row. An open menu or dialog keeps the layout it opened with (no jump under the popup or the overlay). */
export const rowRevealed = (state: RowState): boolean =>
  state.kind === RowStateKind.Hover || state.kind === RowStateKind.Dialog || state.kind === RowStateKind.Focus || (state.kind === RowStateKind.Menu && state.back !== RowStateKind.Rest);

/** The Settings button also needs a project. */
export const settingsRevealed = (state: RowState, hasProject: boolean): boolean => hasProject && rowRevealed(state);
