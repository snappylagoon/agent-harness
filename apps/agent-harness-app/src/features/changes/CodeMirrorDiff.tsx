import { useEffect, useRef } from "react";
import { MergeView } from "@codemirror/merge";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { syntaxHighlighting } from "@codemirror/language";

import { colorTheme, highlight } from "../editor/EditorTheme";
import { resolveViewer } from "../viewer/Registry";
import { languageLoader } from "../viewer/ViewerLanguages";
import type { DiffFile, Hunk } from "./Changes";

const theme = EditorView.theme({
  "&": { backgroundColor: "var(--background)", fontSize: "13px" },
  ".cm-scroller": { fontFamily: "ui-monospace, Consolas, monospace", overflow: "auto" },
  ".cm-gutters": { backgroundColor: "var(--muted)", color: "var(--muted-foreground)", borderColor: "var(--border)" },
  ".cm-deletedLine, .cm-deletedText": { backgroundColor: "color-mix(in oklab, var(--destructive) 15%, transparent)" },
  ".cm-insertedLine, .cm-insertedText": { backgroundColor: "color-mix(in oklab, var(--diff-added) 15%, transparent)" },
});

/** Each hunk is its own comparison: omitted source is never invented or joined to another hunk. */
function HunkDiff({ hunk, path }: { hunk: Hunk; path: string }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (root.current === null) return;
    const starts = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header);
    const extensions = (start: number) => [EditorState.readOnly.of(true), EditorView.editable.of(false), lineNumbers({ formatNumber: (number: number) => String(number + Math.max(1, start) - 1) }), colorTheme, theme, syntaxHighlighting(highlight)];
    const merge = new MergeView({
      parent: root.current,
      a: { doc: hunk.lines.filter((line) => line.kind !== "added").map((line) => line.text).join("\n"), extensions: extensions(Number(starts?.[1] ?? 1)) },
      b: { doc: hunk.lines.filter((line) => line.kind !== "removed").map((line) => line.text).join("\n"), extensions: extensions(Number(starts?.[2] ?? 1)) },
      gutter: true,
    });
    let live = true;
    void languageLoader(resolveViewer(path).language)().then((support) => {
      if (!live || support === null) return;
      merge.a.dispatch({ effects: StateEffect.appendConfig.of(support) });
      merge.b.dispatch({ effects: StateEffect.appendConfig.of(support) });
    }, () => undefined);
    return () => { live = false; merge.destroy(); };
  }, [hunk, path]);
  return <section className="min-w-0"><div className="bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">{hunk.header}</div><div ref={root} className="min-w-0 [&_.cm-mergeView]:overflow-hidden [&_.cm-mergeViewEditors]:min-w-0 [&_.cm-mergeViewEditor]:min-w-0" /></section>;
}

export default function CodeMirrorDiff({ file }: { file: DiffFile }) {
  if (file.binary) return <p className="text-xs text-muted-foreground">Binary file: no lines to show.</p>;
  return <div data-slot="changes-diff" aria-label={`Diff of ${file.path}`} className="min-w-0 overflow-hidden rounded-md border">
    <div className="grid grid-cols-2 border-b bg-muted/30 px-2 py-1 text-xs text-muted-foreground"><span>Before</span><span>After</span></div>
    {file.hunks.length === 0 ? <p className="p-2 text-xs text-muted-foreground">No textual changes.</p> : file.hunks.map((hunk, index) => <HunkDiff key={index} hunk={hunk} path={file.path} />)}
  </div>;
}
