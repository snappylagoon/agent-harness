// What the host sees of a message box, whichever editor is behind it. A textarea has all of it already (so it is one); the CodeMirror editor builds it.

/** The small part of a text box the composer, its pickers and dictation use: the caret, focus and the form around it. */
export type ComposerBoxHandle = {
  focus(): void;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  setSelectionRange(start: number, end: number): void;
  closest(selector: string): Element | null;
  /** Only an editor that can place text at a range has it (the textarea has not). */
  readonly editor?: EditorController;
};

/** The controller of a CodeMirror editor: the document, the selection and a replacement, so a host does not touch the view. */
export type EditorController = {
  getValue(): string;
  /** The name of the language the document is parsed as (`markdown`), or null while none is loaded. */
  getLanguage(): string | null;
  getSelection(): { readonly from: number; readonly to: number };
  /** Replace `[from, to)` with `insert`; the caret goes to `caret` (default: after the insert). It is an edit of the person, so undo covers it. */
  replaceRange(from: number, to: number, insert: string, caret?: number): void;
};
