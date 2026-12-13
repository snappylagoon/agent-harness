import { assertNever } from "@agent-harness/client-sdk";

import type { Fact } from "../../features/memory/Memory";

// The dialog of the memory screen: none, add, edit, remove or the history of a fact. One value (four nullable slots before), so two
// cannot be open together; the draft of the open dialog lives in it.

export const FactDialogKind = { None: "none", Add: "add", Edit: "edit", Remove: "remove", View: "view" } as const;
export type FactDialogKind = (typeof FactDialogKind)[keyof typeof FactDialogKind];

export type AddDraft = { readonly kind: string; readonly newKind: string; readonly statement: string };
export type EditDraft = { readonly fact: Fact; readonly statement: string; readonly tags: string };
export type RemoveChoice = { readonly fact: Fact; readonly withHistory: boolean };

export type FactDialog =
  | { readonly kind: typeof FactDialogKind.None }
  | { readonly kind: typeof FactDialogKind.Add; readonly draft: AddDraft }
  | { readonly kind: typeof FactDialogKind.Edit; readonly draft: EditDraft }
  | { readonly kind: typeof FactDialogKind.Remove; readonly choice: RemoveChoice }
  | { readonly kind: typeof FactDialogKind.View; readonly fact: Fact };

export const NO_FACT_DIALOG: FactDialog = { kind: FactDialogKind.None };

export const FactDialogEventType = { Open: "open", Change: "change", Close: "close" } as const;
export type FactDialogEvent =
  | { readonly type: typeof FactDialogEventType.Open; readonly dialog: Exclude<FactDialog, { readonly kind: typeof FactDialogKind.None }> }
  /** The draft or choice of the dialog of this kind changed; ignored when another is open. */
  | { readonly type: typeof FactDialogEventType.Change; readonly dialog: Exclude<FactDialog, { readonly kind: typeof FactDialogKind.None | typeof FactDialogKind.View }> }
  | { readonly type: typeof FactDialogEventType.Close; readonly kind: FactDialogKind };

export function reduceFactDialog(state: FactDialog, event: FactDialogEvent): FactDialog {
  switch (event.type) {
    case FactDialogEventType.Open:
      return event.dialog;
    case FactDialogEventType.Change:
      return state.kind === event.dialog.kind ? event.dialog : state;
    case FactDialogEventType.Close:
      return state.kind === event.kind ? NO_FACT_DIALOG : state;
    default:
      return assertNever(event, "fact dialog event");
  }
}
