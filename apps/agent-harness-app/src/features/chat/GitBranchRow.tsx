import { CopyIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { Spinner } from "@/components/ui/spinner";
import { CommandItem } from "@/components/ui/command";

import type { GitBranchRowView } from "./GitBranchChipState";

// One branch of the picker: the name (cut with an ellipsis), a tick on the current one, a copy-name button that shows on hover or focus, and, for a branch another worktree
// holds, the reason under the name. A row that cannot be picked is `disabled` (cmdk sets aria-disabled and never selects it).

export const COPY_BRANCH_LABEL = "Copy branch name";

export function GitBranchRow({ repo, row, onPick }: { repo: string; row: GitBranchRowView; onPick: (repo: string, branch: string) => void }) {
  const copy = (event: MouseEvent): void => {
    event.stopPropagation();
    void navigator.clipboard?.writeText(row.name);
  };
  return (
    <CommandItem value={`${repo}\n${row.name}`} disabled={row.disabled} data-slot="git-branch-row" data-checked={row.current} data-current={row.current} data-branch={row.name} onSelect={() => onPick(repo, row.name)}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{row.name}</span>
        {row.reason === null ? null : <span className="truncate text-xs text-muted-foreground">{row.reason}</span>}
      </span>
      {row.switching ? <Spinner aria-label="Switching" /> : null}
      <button
        type="button"
        aria-label={COPY_BRANCH_LABEL}
        onClick={copy}
        className="pointer-events-auto! inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/command-item:opacity-100"
      >
        <CopyIcon aria-hidden className="size-3.5" />
      </button>
    </CommandItem>
  );
}
