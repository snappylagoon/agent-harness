import { history, historyKeymap, insertNewline } from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, placeholder } from "@codemirror/view";
import type { KeyBinding } from "@codemirror/view";

import { colorTheme, highlight } from "./EditorTheme";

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

const keyBindings = (keys: readonly string[], run: KeyBinding["run"]): KeyBinding[] => keys.map((key) => ({ key, run }));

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

export const historyKeys = (): readonly KeyBinding[] => historyKeymap;

export const keys = (bindings: readonly KeyBinding[]): Extension => keymap.of([...bindings]);

export type Autosize = { readonly minHeight: string; readonly maxHeight: string };

export const autosizeTheme = ({ minHeight, maxHeight }: Autosize): Extension =>
  EditorView.theme({
    "&": { maxHeight, fontSize: "inherit", backgroundColor: "transparent" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "auto" },
    ".cm-content": { minHeight, padding: "8px 10px", boxSizing: "border-box", caretColor: "var(--foreground)" },
    ".cm-line": { padding: "0" },
    ".cm-placeholder": { color: "var(--muted-foreground)" },
  });

/** A page-high box for a long text such as YAML: monospace, a quiet gutter, and no outline of its own (the host draws the border). */
export const pageTheme = (): Extension =>
  EditorView.theme({
    "&": { minHeight: "60vh", backgroundColor: "transparent" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "var(--font-mono, ui-monospace, Consolas, monospace)", fontSize: "0.875rem", lineHeight: "1.5" },
    ".cm-content": { padding: "8px 0", caretColor: "var(--foreground)" },
    ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--muted-foreground)" },
  });
