import { useState } from "react";
import { FileKindIcon } from "../kinds/FileKindIcon";
import { PathKind } from "../kinds/KindIcons";
import { Button } from "@/components/ui/button";
import { ChevronRightIcon, FileDiffIcon } from "lucide-react";

import { chipText } from "./Changes";
import { showTurnFileDiff } from "./Focus";
import { useTurnChanges } from "./useTurnChanges";

const Expansion = { Collapsed: "collapsed", Expanded: "expanded" } as const;
type Expansion = (typeof Expansion)[keyof typeof Expansion];
const toggleExpansion = (current: Expansion): Expansion => current === Expansion.Collapsed ? Expansion.Expanded : Expansion.Collapsed;

// The summary on a turn card ("3 files +12 -4"): what the turn changed in the working folder. The list is the session's one (every card reads the same query entry, not one call each);
// a turn with no changed file, a folder with no snapshots and a failed read show nothing. A press expands the list; each file opens its historical diff tab.

export function TurnChip({ sessionId, turnId }: { sessionId: string; turnId: string }) {
  // Collapsed <-> expanded are local synchronous transitions; file review leaves expansion unchanged.
  const [expansion, setExpansion] = useState<Expansion>(Expansion.Collapsed);
  const { turns } = useTurnChanges(sessionId);
  const turn = turns.find((one) => one.turnId === turnId);
  const text = turn === undefined ? null : chipText(turn);
  return text === null || turn === undefined ? null : (
    <div data-slot="turn-changes-chip" className="w-full min-w-0 overflow-hidden rounded-xl border bg-muted/30 text-sm">
      <div className="flex items-center gap-2 p-2">
        <button type="button" aria-expanded={expansion === Expansion.Expanded} aria-label={`${turn.files.length} files changed`} className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 text-left hover:bg-muted" onClick={() => setExpansion(toggleExpansion)}>
          <span>{turn.files.length} {turn.files.length === 1 ? "file" : "files"} changed</span>
          {turn.files.some((file) => file.added !== null) ? <span className="whitespace-nowrap tabular-nums"><span className="text-diff-added">+{turn.added}</span> <span className="text-destructive">-{turn.removed}</span></span> : <span className="text-muted-foreground">binary</span>}
          <ChevronRightIcon className={`size-4 shrink-0 text-muted-foreground transition-transform ${expansion === Expansion.Expanded ? "rotate-90" : ""}`} />
        </button>
        <Button type="button" size="sm" variant="outline" onClick={() => showTurnFileDiff(sessionId, turnId, turn.files[0]!.path)}><FileDiffIcon />Review</Button>
      </div>
      {expansion === Expansion.Expanded ? <ul className="border-t p-1">{turn.files.map((file) => {
        const parts = file.path.split(/[\\/]/);
        const name = parts.pop() ?? file.path;
        return <li key={file.path}><button type="button" data-slot="turn-changed-file" title={file.path} className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted" onClick={() => showTurnFileDiff(sessionId, turnId, file.path)}>
          <FileKindIcon path={file.path} kind={PathKind.File} className="size-4 shrink-0" />
          <span className="truncate">{name}</span><span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" dir="rtl">{parts.join("/")}</span>
          {file.added === null ? <span className="text-xs text-muted-foreground">binary</span> : <span className="shrink-0 whitespace-nowrap tabular-nums"><span className="text-diff-added">+{file.added}</span> <span className="text-destructive">-{file.removed}</span></span>}
        </button></li>;
      })}</ul> : null}
    </div>
  );
}
