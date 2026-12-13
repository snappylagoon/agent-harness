import type { VersionDiff } from "@agent-harness/client-sdk";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";

import { hunkLine, refusalOf, sideBySide, valueText } from "./History";
import type { HistorySource, HunkLine, VersionRef } from "./History";
import { useVersionDiff } from "./useVersions";

// What the host says changed between two versions: a table of the structured changes, then the line hunks of the text values. This is the server's answer shown
// as it came (`versions.diff`); nothing is recomputed here. Every value is a text node, never markup: a document is untrusted input.

type Layout = "unified" | "side";
type Hunk = VersionDiff["text"][number]["hunks"][number];

const MARK_CLASS = { same: "", removed: "bg-destructive/10 text-destructive", added: "bg-primary/10 text-primary" } as const;
const MARK_SIGN = { same: " ", removed: "-", added: "+" } as const;

const labelOf = (ref: number | "builtin"): string => (ref === "builtin" ? "built-in" : `v${ref}`);

function Line({ line }: { line: HunkLine | null }) {
  if (line === null) {
    return <div className="min-h-5" />;
  }
  return (
    <div className={cn("flex min-h-5 gap-2 px-2 whitespace-pre-wrap break-words", MARK_CLASS[line.mark])}>
      <span aria-hidden="true" className="select-none">{MARK_SIGN[line.mark]}</span>
      <span>{line.text}</span>
    </div>
  );
}

function HunkView({ hunk, layout }: { hunk: Hunk; layout: Layout }) {
  const header = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
  return (
    <div className="overflow-x-auto rounded-md border font-mono text-xs">
      <div className="bg-muted px-2 py-0.5 text-muted-foreground">{header}</div>
      {layout === "unified" ? (
        hunk.lines.map((raw, at) => <Line key={at} line={hunkLine(raw)} />)
      ) : (
        <div className="grid grid-cols-2 divide-x">
          {sideBySide(hunk.lines).map((row, at) => (
            <div key={at} className="contents">
              <Line line={row.left} />
              <Line line={row.right} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The result of a diff, already read. Exported for a host that has one at hand. */
export function DiffBody({ diff }: { diff: VersionDiff }) {
  const [layout, setLayout] = useState<Layout>("unified");
  if (diff.identical) {
    return <p className="text-sm text-muted-foreground">Identical: nothing differs between {labelOf(diff.from)} and {labelOf(diff.to)}.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      {diff.changes.length === 0 ? null : (
        <table aria-label="Changed keys" className="w-full table-fixed border-collapse text-left text-xs">
          <thead>
            <tr className="text-muted-foreground">
              <th scope="col" className="w-1/4 py-1 pr-2 font-medium">Key</th>
              <th scope="col" className="w-16 py-1 pr-2 font-medium">Change</th>
              <th scope="col" className="py-1 pr-2 font-medium">{labelOf(diff.from)}</th>
              <th scope="col" className="py-1 font-medium">{labelOf(diff.to)}</th>
            </tr>
          </thead>
          <tbody>
            {diff.changes.map((change) => (
              <tr key={`${change.op}:${change.path}`} className="border-t align-top">
                <td className="py-1 pr-2 font-mono break-all">{change.path}</td>
                <td className="py-1 pr-2">{change.op}</td>
                <td className="py-1 pr-2 font-mono break-all whitespace-pre-wrap">{valueText(change.before)}</td>
                <td className="py-1 font-mono break-all whitespace-pre-wrap">{valueText(change.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {diff.text.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <div role="group" aria-label="Text layout" className="flex gap-1">
            <Button type="button" size="xs" variant="outline" aria-pressed={layout === "unified"} onClick={() => setLayout("unified")}>Unified</Button>
            <Button type="button" size="xs" variant="outline" aria-pressed={layout === "side"} onClick={() => setLayout("side")}>Side by side</Button>
          </div>
          {diff.text.map((entry) => (
            <section key={entry.path} aria-label={`Text of ${entry.path}`} className="flex flex-col gap-1">
              <h4 className="font-mono text-xs text-muted-foreground">{entry.path}</h4>
              {entry.hunks.map((hunk, at) => (
                <HunkView key={at} hunk={hunk} layout={layout} />
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/** The server's diff of `from` to `to` for the source: loading, the refusal in place, or the diff. */
export function VersionCompare({ source, from, to }: { source: HistorySource; from: VersionRef; to: VersionRef }) {
  const found = useVersionDiff(source, from, to);
  return (
    <div role="region" aria-label={`Changes from ${from === "latest" ? "current" : `v${from}`} to ${to === "latest" ? "current" : `v${to}`}`} className="flex flex-col gap-2">
      {found.isError ? <p role="alert" className="text-sm text-destructive">{refusalOf(found.error)}</p> : null}
      {found.isPending ? <Spinner className="size-4" /> : null}
      {found.isSuccess ? <DiffBody diff={found.data} /> : null}
    </div>
  );
}
