import { cn } from "cn";
import { ChevronDownIcon, FolderIcon, FolderOpenIcon } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { RowContextMenu } from "./RowContextMenu";
import { RowAction } from "./RowMenu";
import type { SessionFolder } from "./SessionFolders";
import { TREE_BRANCH } from "./TreeBranch";

const ACTIONS: readonly RowAction[] = [RowAction.Rename, RowAction.DeleteFolder];

/** A folder of sessions, drawn as the sub-agent drawer: a header row that opens a connected list. */
export function FolderSection({ folder, expanded, holdsCurrent, onToggle, onRename, onDelete, rows }: {
  folder: SessionFolder; expanded: boolean; holdsCurrent: boolean; onToggle: () => void; onRename: (name: string) => void; onDelete: () => void;
  rows: readonly { readonly id: string; readonly node: ReactNode }[];
}) {
  const listId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (): void => {
    if (draft !== null) onRename(draft);
    setDraft(null);
  };
  const Icon = expanded ? FolderOpenIcon : FolderIcon;
  const header = "flex h-(--chrome-control-height) w-full min-w-0 items-center gap-1.5 rounded-md px-1 text-left text-sm";
  return (
    <div data-slot="session-folder" className="min-w-0">
      <RowContextMenu label={`Actions for folder ${folder.name}`} actions={ACTIONS} run={(action) => (action === RowAction.Rename ? setDraft(folder.name) : onDelete())}>
        {draft === null ? (
          <button type="button" aria-expanded={expanded} aria-controls={listId} onClick={onToggle}
            className={cn(header, "cursor-pointer outline-none hover:bg-sidebar-accent/50 focus-visible:ring-3 focus-visible:ring-sidebar-ring/50", !expanded && holdsCurrent && "bg-sidebar-accent")}>
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate font-medium">{folder.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{rows.length}</span>
            <ChevronDownIcon className={cn("ml-auto size-4 shrink-0 text-muted-foreground", expanded && "rotate-180")} aria-hidden="true" />
          </button>
        ) : (
          <div className={header}>
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <input aria-label="Folder name" autoFocus value={draft} maxLength={80} onFocus={(event) => event.target.select()} onChange={(event) => setDraft(event.target.value)} onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit();
                if (event.key === "Escape") setDraft(null);
              }}
              className="min-w-0 flex-1 rounded-sm border border-sidebar-ring bg-transparent px-1 outline-none" />
          </div>
        )}
      </RowContextMenu>
      <ul id={listId} aria-label={`Sessions in ${folder.name}`} hidden={!expanded} className={expanded ? "ml-3 flex flex-col pt-1" : "hidden"}>
        {expanded ? rows.map((row) => <li key={row.id} className={TREE_BRANCH}>{row.node}</li>) : null}
      </ul>
    </div>
  );
}
