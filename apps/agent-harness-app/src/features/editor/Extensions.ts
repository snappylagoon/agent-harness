// The named extension factories a profile is built from. Each one is small and stands alone, so a new profile composes the ones it needs.
import { history, historyKeymap, insertNewline } from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, placeholder } from "@codemirror/view";
import type { KeyBinding } from "@codemirror/view";

import { colorTheme, highlight } from "./EditorTheme";

/** What the host does for the editor: the commands a keymap may call. A command the host does not handle is left undefined. */
export type EditorCommands = {
  readonly onSubmit?: () => void;
  readonly onSave?: () => void;
};

export const wrapping = (): Extension => EditorView.lineWrapping;
export const showLineNumbers = (): Extension => lineNumbers();
export const placeholderText = (text: string): Extension => placeholder(text);
export const readOnlyState = (): Extension => EditorState.readOnly.of(true);
export const undoHistory = (): Extension => history();
export const colours = (): Extension => [colorTheme, syntaxHighlighting(highlight)];

/** The key of a keymap binding is a CodeMirror key name: `Mod` is Ctrl, or Cmd on a Mac. */
const keyBindings = (keys: readonly string[], run: KeyBinding["run"]): KeyBinding[] => keys.map((key) => ({ key, run }));

/** Enter, Ctrl or Cmd+Enter and Alt+Enter submit (never while an IME is composing); Shift+Enter is a plain new line. The host decides what a submit does. */
export function submitKeys(commands: EditorCommands): readonly KeyBinding[] {
  const { onSubmit } = commands;
  if (onSubmit === undefined) return [];
  return [
    ...keyBindings(["Enter", "Mod-Enter", "Alt-Enter"], (view) => {
      if (view.composing) return false;
      onSubmit();
      return true;
    }),
    { key: "Shift-Enter", run: insertNewline },
  ];
}

/** Undo and redo. */
export const historyKeys = (): readonly KeyBinding[] => historyKeymap;

export const keys = (bindings: readonly KeyBinding[]): Extension => keymap.of([...bindings]);

export type Autosize = { readonly minHeight: string; readonly maxHeight: string };

/**
 * The box grows with its text between two heights, as the textarea of the composer does (`field-sizing: content`), and scrolls past the larger one.
 * It has the textarea's padding (8px above and below, 10px at the sides) and takes its text size from the host element.
 */
export const autosizeTheme = ({ minHeight, maxHeight }: Autosize): Extension =>
  EditorView.theme({
    "&": { maxHeight, fontSize: "inherit", backgroundColor: "transparent" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "auto" },
    ".cm-content": { minHeight, padding: "8px 10px", boxSizing: "border-box", caretColor: "var(--foreground)" },
    ".cm-line": { padding: "0" },
    ".cm-placeholder": { color: "var(--muted-foreground)" },
  });
