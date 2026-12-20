import { assertNever } from "@agent-harness/client-sdk";

import { AskKind } from "./ComposerContextMenuAsk";
import type { OpenAsk } from "./ComposerContextMenuAsk";


export const MenuKind = { Idle: "idle", Picker: "picker", Approval: "approval", Question: "question" } as const;
export type MenuKind = (typeof MenuKind)[keyof typeof MenuKind];

export type Held = { readonly kind: typeof MenuKind.Approval | typeof MenuKind.Question; readonly askId: string };

export type MenuState =
  | { readonly kind: typeof MenuKind.Idle }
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
