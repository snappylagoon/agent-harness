import { assertNever } from "@agent-harness/client-sdk";

import { AskKind } from "./ComposerContextMenuAsk";
import type { OpenAsk } from "./ComposerContextMenuAsk";

// What the composer's context menu (slot `chat.composer.context_menu`) shows above the box, one thing at a time. A waiting ask owns the menu
// (it is a protected surface: nothing replaces or hides it for good), but the `/` and `$` picker may open over it for as long as the person
// is picking (a command such as /stop must stay reachable), and the ask comes back when the picker closes.

export const MenuKind = { Idle: "idle", Picker: "picker", Approval: "approval", Question: "question" } as const;
export type MenuKind = (typeof MenuKind)[keyof typeof MenuKind];

/** An ask that holds the menu, by its kind and id. */
export type Held = { readonly kind: typeof MenuKind.Approval | typeof MenuKind.Question; readonly askId: string };

export type MenuState =
  | { readonly kind: typeof MenuKind.Idle }
  /** The picker is open; `over` is the ask it opened over, which returns when the picker closes. */
  | { readonly kind: typeof MenuKind.Picker; readonly over: Held | null }
  | ({ readonly kind: typeof MenuKind.Approval } & Held)
  | ({ readonly kind: typeof MenuKind.Question } & Held);

export const MENU_IDLE: MenuState = { kind: MenuKind.Idle };

export const MenuEventType = { AskRaised: "ask_raised", AskResolved: "ask_resolved", PickerOpened: "picker_opened", PickerClosed: "picker_closed" } as const;
export type MenuEvent =
  | { readonly type: typeof MenuEventType.AskRaised; readonly ask: OpenAsk }
  | { readonly type: typeof MenuEventType.AskResolved }
  | { readonly type: typeof MenuEventType.PickerOpened }
  | { readonly type: typeof MenuEventType.PickerClosed };

const heldOf = (ask: OpenAsk): Held => ({ kind: ask.kind === AskKind.Approval ? MenuKind.Approval : MenuKind.Question, askId: ask.askId });
const stateOf = (held: Held): MenuState => ({ ...held });

export function reduceMenu(state: MenuState, event: MenuEvent): MenuState {
  switch (event.type) {
    case MenuEventType.AskRaised:
      // a picker in use is not taken from the person: the ask waits behind it
      return state.kind === MenuKind.Picker ? { kind: MenuKind.Picker, over: heldOf(event.ask) } : stateOf(heldOf(event.ask));
    case MenuEventType.AskResolved:
      return state.kind === MenuKind.Picker ? { kind: MenuKind.Picker, over: null } : state.kind === MenuKind.Idle ? state : MENU_IDLE;
    case MenuEventType.PickerOpened:
      switch (state.kind) {
        case MenuKind.Idle:
          return { kind: MenuKind.Picker, over: null };
        case MenuKind.Approval:
        case MenuKind.Question:
          return { kind: MenuKind.Picker, over: { kind: state.kind, askId: state.askId } };
        case MenuKind.Picker:
          return state;
        default:
          return assertNever(state, "menu kind");
      }
    case MenuEventType.PickerClosed:
      return state.kind === MenuKind.Picker ? (state.over === null ? MENU_IDLE : stateOf(state.over)) : state;
    default:
      return assertNever(event, "menu event");
  }
}

/** Is the picker's popover drawn? Only when the menu is the picker's. */
export function showsPicker(state: MenuState): boolean {
  switch (state.kind) {
    case MenuKind.Picker:
      return true;
    case MenuKind.Idle:
    case MenuKind.Approval:
    case MenuKind.Question:
      return false;
    default:
      return assertNever(state, "menu kind");
  }
}

/** The ask the menu holds or has set aside for the picker, or null. */
export function heldOfMenu(state: MenuState): Held | null {
  switch (state.kind) {
    case MenuKind.Picker:
      return state.over;
    case MenuKind.Approval:
    case MenuKind.Question:
      return { kind: state.kind, askId: state.askId };
    case MenuKind.Idle:
      return null;
    default:
      return assertNever(state, "menu kind");
  }
}
