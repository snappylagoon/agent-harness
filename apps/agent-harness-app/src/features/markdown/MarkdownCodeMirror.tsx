import { useLayoutEffect, useEffect, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { codeFolding, foldGutter, foldKeymap, foldAll, unfoldAll, forceParsing } from "@codemirror/language";
import { ayuLight, ayuDark } from "codemirror-theme-ayu";
import { FoldVerticalIcon, UnfoldVerticalIcon } from "lucide-react";
import { Tip } from "../sidebar/Tip";
import { Button } from "@/components/ui/button";
import { RichBlock } from "./RichBlock";
import type { CodeFenceProps } from "./CodeFence";
import { hasLongLine } from "../viewer/ViewerLanguages";
import { loadCodeLanguage } from "./CodeLanguages";

const geometry = EditorView.theme({
  "&": { fontSize: "13px", backgroundColor: "var(--code-block-background)" },
  ".cm-scroller": { fontFamily: "ui-monospace, Consolas, monospace", overflowX: "auto" },
  ".cm-gutters": { backgroundColor: "transparent", border: "none" },
  ".cm-foldGutter .cm-gutterElement": { cursor: "pointer" },
  ".cm-content": { padding: "8px 0" },
});
/** One read-only editor per fence. Appends preserve existing folds; language loads cannot overwrite a newer selection. */
export function MarkdownCodeMirror({ text, language }: CodeFenceProps) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const languageSlot = useRef(new Compartment());
  useLayoutEffect(() => {
    if (root.current === null) return;
    const themeSlot = new Compartment();
    const theme = () => document.documentElement.classList.contains("dark") ? ayuDark : ayuLight;
    const view = new EditorView({ parent: root.current, state: EditorState.create({ doc: text, extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ "aria-label": "Code block" }), lineNumbers(), codeFolding(), foldGutter(), keymap.of(foldKeymap), themeSlot.of(theme()), geometry, languageSlot.current.of([])] }) });
    editor.current = view;
    const observer = new MutationObserver(() => view.dispatch({ effects: themeSlot.reconfigure(theme()) }));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => { observer.disconnect(); editor.current = null; view.destroy(); };
  }, []);
  useLayoutEffect(() => {
    const view = editor.current;
    if (view === null) return;
    const previous = view.state.doc.toString();
    if (previous === text) return;
    let prefix = 0;
    while (prefix < previous.length && prefix < text.length && previous[prefix] === text[prefix]) prefix++;
    view.dispatch({ changes: { from: prefix, to: previous.length, insert: text.slice(prefix) } });
  }, [text]);
  const longLine = hasLongLine(text);
  useEffect(() => {
    const view = editor.current;
    if (view === null) return;
    let live = true;
    view.dispatch({ effects: languageSlot.current.reconfigure([]) });
    if (!longLine) void loadCodeLanguage(language).then(support => { if (live) view.dispatch({ effects: languageSlot.current.reconfigure(support ?? []) }); }, () => undefined);
    return () => { live = false; };
  }, [language, longLine]);
  const collapse = () => { const view = editor.current; if (view !== null) { forceParsing(view, view.state.doc.length, 100); foldAll(view); } };
  return <RichBlock code type={language} copyText={() => text} actions={<><Tip label="Collapse all"><Button variant="ghost" size="icon-xs" aria-label="Collapse all" onClick={collapse}><FoldVerticalIcon /></Button></Tip><Tip label="Expand all"><Button variant="ghost" size="icon-xs" aria-label="Expand all" onClick={() => { if (editor.current !== null) unfoldAll(editor.current); }}><UnfoldVerticalIcon /></Button></Tip></>}>
    <div ref={root} data-slot="markdown-code-editor" data-language={language} className="min-w-0 overflow-hidden rounded-b-md" />
  </RichBlock>;
}
