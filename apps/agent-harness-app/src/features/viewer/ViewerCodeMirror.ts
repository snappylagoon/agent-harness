import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";

import { colorTheme, highlight } from "../editor/EditorTheme";
import type { FilePosition } from "../files/FilePosition";
import type { LanguageId } from "./Registry";
import { hasLongLine, languageLoader } from "./ViewerLanguages";

const theme = EditorView.theme({
  "&": { backgroundColor: "var(--background)", height: "100%", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "ui-monospace, Consolas, monospace", overflow: "auto" },
  ".cm-gutters": { backgroundColor: "var(--muted)", color: "var(--muted-foreground)", border: "none" },
  "&.cm-focused": { outline: "2px solid var(--ring)", outlineOffset: "-2px" },
});

/** What a viewer adds to the read-only default: it can be edited (`onChange` hears each edit), wrap long lines, and name its text for assistive tools. */
export type ViewerOptions = {
  readonly editable?: boolean;
  readonly wrap?: boolean;
  readonly label?: string;
  readonly onChange?: (content: string) => void;
};

const External = Annotation.define<boolean>();

const editing = (editable: boolean): Extension => (editable ? [] : [EditorState.readOnly.of(true), EditorView.editable.of(false)]);

export type ViewerEditor = {
  readonly view: EditorView;
  setContent(content: string, language: LanguageId): void;
  jumpTo(position: FilePosition): void;
  /** Switches between read-only and editable on the same view, so the text, caret and scroll stay. */
  setEditable(editable: boolean): void;
  destroy(): void;
};

export function createViewerEditor(parent: HTMLElement, content: string, language: LanguageId, options: ViewerOptions = {}): ViewerEditor {
  const languageSlot = new Compartment();
  const wrapSlot = new Compartment();
  const editSlot = new Compartment();
  const wrapping = (): Extension => (options.wrap === true ? EditorView.lineWrapping : []);
  let onChange = options.onChange;
  let current: LanguageId | null = null;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: content,
      extensions: [
        editSlot.of(editing(options.editable === true)),
        history(),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !update.transactions.some((transaction) => transaction.annotation(External))) onChange?.(update.state.doc.toString());
        }),
        ...(options.label === undefined ? [] : [EditorView.contentAttributes.of({ "aria-label": options.label, spellcheck: "false" })]),
        lineNumbers(),
        foldGutter(),
        bracketMatching(),
        highlightSelectionMatches(),
        keymap.of([...searchKeymap, ...foldKeymap, ...historyKeymap, ...defaultKeymap]),
        syntaxHighlighting(highlight),
        colorTheme,
        theme,
        languageSlot.of([]),
        wrapSlot.of(wrapping()),
      ],
    }),
  });
  let generation = 0;
  let destroyed = false;

  const setContent = (next: string, nextLanguage: LanguageId): void => {
    const same = view.state.doc.toString() === next;
    if (same && current === nextLanguage) return;
    current = nextLanguage;
    const mine = ++generation;
    if (!same) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next }, annotations: External.of(true) });
    if (hasLongLine(next)) {
      view.dispatch({ effects: [languageSlot.reconfigure([]), wrapSlot.reconfigure(wrapping())] });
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
    jumpTo: ({ line, column = 1 }) => {
      const row = view.state.doc.line(Math.min(line, view.state.doc.lines));
      const anchor = row.from + Math.min(column - 1, row.length);
      view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    },
    setEditable: (editable) => view.dispatch({ effects: editSlot.reconfigure(editing(editable)) }),
    destroy: () => {
      destroyed = true;
      view.destroy();
    },
  };
}
