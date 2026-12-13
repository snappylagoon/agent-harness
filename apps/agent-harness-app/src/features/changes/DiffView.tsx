import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { loadHighlighter } from "@/components/ui/lib/highlighter";
import { cn } from "cn";

import { hunkRows, languageOf } from "./Changes";
import type { DiffFile } from "./Changes";

// The diff of one file: the rows of its hunks (`hunkRows`), the text of each coloured by the app's highlighter (the language of the file's extension; plain text until it
// loads or when there is none), over the green and red of added and removed lines.

const MARK = { same: "  ", removed: "- ", added: "+ " } as const;

export function DiffView({ file }: { file: DiffFile }) {
  const rows = hunkRows(file);
  const body = rows.filter((row) => row.header !== true);
  const code = body.map((row) => row.text).join("\n");
  const [lines, setLines] = useState<ReactNode[][] | null>(null);
  useEffect(() => {
    const language = languageOf(file.path);
    setLines(null);
    if (language === null || file.binary || code === "") {
      return undefined;
    }
    let live = true;
    void loadHighlighter(language)
      .then((highlighter) => (live && highlighter !== null ? setLines(highlighter.highlight(code).lines) : undefined))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [file.path, file.binary, code]);
  if (file.binary) {
    return <p className="text-xs text-muted-foreground">Binary file: no lines to show.</p>;
  }
  let at = 0;
  return (
    <pre data-slot="changes-diff" aria-label={`Diff of ${file.path}`} className="max-h-96 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-xs whitespace-pre">
      {rows.map((row, index) => {
        if (row.header === true) {
          return (
            <div key={index} data-diff="header" className="text-muted-foreground">
              {row.text}
            </div>
          );
        }
        const rendered = lines?.[at];
        at += 1;
        return (
          <div key={index} data-diff={row.kind} className={cn(row.kind === "added" && "bg-emerald-500/15", row.kind === "removed" && "bg-destructive/15")}>
            {MARK[row.kind]}
            {rendered ?? row.text}
          </div>
        );
      })}
    </pre>
  );
}
