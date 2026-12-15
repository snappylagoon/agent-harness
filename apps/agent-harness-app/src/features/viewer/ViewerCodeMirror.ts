// The only module that statically imports CodeMirror. It is reached through `CodeViewer`, which only `LazyCodeViewer` loads (dynamic import).
// A read-only editor: line numbers, folding, search, bracket matching, syntax colours from the app's CSS variables (light and dark follow the theme).
import { defaultKeymap } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";

import type { LanguageId } from "./Registry";
import { hasLongLine, languageLoader } from "./ViewerLanguages";

const theme = EditorView.theme({
  "&": { color: "var(--foreground)", backgroundColor: "var(--background)", height: "100%", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "ui-monospace, Consolas, monospace", overflow: "auto" },
  ".cm-gutters": { backgroundColor: "var(--muted)", color: "var(--muted-foreground)", border: "none" },
  "&.cm-focused": { outline: "2px solid var(--ring)" },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "color-mix(in oklab, var(--primary) 30%, transparent)",
  },
  ".cm-panels": { backgroundColor: "var(--popover)", color: "var(--popover-foreground)", borderColor: "var(--border)" },
});

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--chart-1)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--chart-2)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--chart-3)" },
  { tag: tags.comment, color: "var(--muted-foreground)", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.propertyName], color: "var(--chart-4)" },
  { tag: [tags.typeName, tags.className], color: "var(--chart-5)" },
  { tag: tags.heading, fontWeight: "bold" },
]);

export type ViewerEditor = {
  readonly view: EditorView;
  /** Replaces the document and the language in place; an older language load that finishes later is ignored. */
  setContent(content: string, language: LanguageId): void;
  destroy(): void;
};

export function createViewerEditor(parent: HTMLElement, content: string, language: LanguageId): ViewerEditor {
  const languageSlot = new Compartment();
  const wrapSlot = new Compartment();
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: content,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        lineNumbers(),
        foldGutter(),
        bracketMatching(),
        highlightSelectionMatches(),
        keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap]),
        syntaxHighlighting(highlight),
        theme,
        languageSlot.of([]),
        wrapSlot.of([]), // wrap is off by default and never on for a document with a very long line
      ],
    }),
  });
  let generation = 0;
  let destroyed = false;

  const setContent = (next: string, nextLanguage: LanguageId): void => {
    const mine = ++generation;
    if (view.state.doc.toString() !== next) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
    if (hasLongLine(next)) {
      view.dispatch({ effects: [languageSlot.reconfigure([]), wrapSlot.reconfigure([])] });
      return;
    }
    void languageLoader(nextLanguage)().then(
      (support) => {
        if (destroyed || mine !== generation) return;
        view.dispatch({ effects: languageSlot.reconfigure(support ?? []) });
      },
      () => undefined,
    );
  };

  setContent(content, language);
  return {
    view,
    setContent,
    destroy: () => {
      destroyed = true;
      view.destroy();
    },
  };
}
