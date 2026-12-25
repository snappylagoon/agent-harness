import type { PillKind, ReferenceState } from "./ReferenceTokens";


export type ComposerBoxHandle = {
  focus(): void;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  setSelectionRange(start: number, end: number): void;
  closest(selector: string): Element | null;
  readonly editor?: EditorController;
};

export type EditorController = {
  getValue(): string;
  getLanguage(): string | null;
  getSelection(): { readonly from: number; readonly to: number };
  replaceRange(from: number, to: number, insert: string, caret?: number): void;
  undo(): boolean;
  pills(kind?: PillKind): readonly { readonly kind: PillKind; readonly id: string; readonly label: string; readonly state: ReferenceState; readonly from: number; readonly to: number }[];
  removePill(range: { readonly from: number; readonly to: number }): void;
};
