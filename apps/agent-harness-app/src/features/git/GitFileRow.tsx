import { ChevronDownIcon, ChevronRightIcon, FileIcon, MinusIcon, PlusIcon, Undo2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { Tip } from "../sidebar/Tip";
import type { GitFile } from "../../client/Git";
import { GitSection, dirOf, nameOf, statusLetter, statusWord } from "./GitPanelState";
import type { GitRow } from "./GitPanelState";

const INDENT_REM = 0.75;

/** One folder or file row. Every path is rendered as plain text. */
export function GitRowView({ row, section, onOpen, onToggleFolder, onStage, onUnstage, onDiscard }: {
  readonly row: GitRow;
  readonly section: GitSection;
  readonly onOpen: (file: GitFile) => void;
  readonly onToggleFolder: (key: string) => void;
  readonly onStage: (file: GitFile) => void;
  readonly onUnstage: (file: GitFile) => void;
  readonly onDiscard: (file: GitFile) => void;
}) {
  const indent = { paddingLeft: `${row.depth * INDENT_REM + 0.25}rem` };
  if (row.kind === "folder") {
    return (
      <li data-folder={row.key} style={indent}>
        <Button type="button" variant="ghost" size="sm" aria-expanded={!row.collapsed} className="h-(--chrome-control-height) w-full justify-start gap-1 px-1 text-xs" onClick={() => onToggleFolder(row.key)}>
          {row.collapsed ? <ChevronRightIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
          <span className="truncate">{row.name}</span>
        </Button>
      </li>
    );
  }
  const { file } = row;
  const dir = dirOf(file.path);
  const staged = section === GitSection.Staged;
  const letter = statusLetter(file, section);
  return (
    <li data-file={file.path} data-section={section} style={indent} className="group/row flex min-h-(--chrome-control-height) items-center gap-1 pr-1 hover:bg-muted/60 focus-within:bg-muted/60">
      <button type="button" className="flex min-h-(--chrome-control-height) min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1 text-left text-sm focus-visible:outline focus-visible:outline-offset-[-1px]"
        aria-label={`Open ${staged ? "staged" : "unstaged"} diff of ${file.path}`} title={file.path} onClick={() => onOpen(file)}>
        <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="shrink-0 truncate">{nameOf(file.path)}</span>
        {dir === "" || row.depth > 0 ? null : <span className="min-w-0 truncate text-xs text-muted-foreground">{dir}</span>}
      </button>
      {file.binary ? <span className="shrink-0 text-xs text-muted-foreground">binary</span> : (
        <span className="shrink-0 font-mono text-xs"><span className="text-emerald-600 dark:text-emerald-400">+{file.added}</span> <span className="text-destructive">-{file.removed}</span></span>
      )}
      <span className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100">
        {staged ? (
          <Tip label="Unstage file">
            <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={`Unstage ${file.path}`} onClick={() => onUnstage(file)}><MinusIcon aria-hidden /></Button>
          </Tip>
        ) : (
          <>
            <Tip label="Discard changes">
              <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={`Discard changes to ${file.path}`} onClick={() => onDiscard(file)}><Undo2Icon aria-hidden /></Button>
            </Tip>
            <Tip label="Stage file">
              <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={`Stage ${file.path}`} onClick={() => onStage(file)}><PlusIcon aria-hidden /></Button>
            </Tip>
          </>
        )}
      </span>
      <span className="w-4 shrink-0 text-center font-mono text-xs text-muted-foreground" title={statusWord(file, section)}>
        <span aria-hidden>{letter}</span><span className="sr-only">{statusWord(file, section)}</span>
      </span>
    </li>
  );
}
