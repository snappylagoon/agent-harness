import { FadeText } from "@/components/ui/fade-text";
import { GitBranchIcon } from "lucide-react";
import { useRef } from "react";

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandList } from "@/components/ui/command";
import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import { messageOf } from "../../lib/Errors";
import { GitBranchRow } from "./GitBranchRow";
import { GIT_BRANCH_CHIP_SIZE, GitBranchEventKind, GitBranchPhase, NO_BRANCHES_TEXT, SEARCH_BRANCHES_TEXT, gitBranchChipView } from "./GitBranchChipState";
import { useTaskFolderPick } from "./TaskFolderChip";
import { GitBranchTargetKind, useGitBranches } from "./useGitBranches";
import type { GitBranchTarget } from "./useGitBranches";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { Tip } from "../sidebar/Tip";


export function GitBranchChip({ sessionId, running }: { sessionId: string | null; running: boolean }) {
  const projectId = useSidebarProject();
  const pickedFolder = useTaskFolderPick();
  const target: GitBranchTarget | null =
    sessionId !== null
      ? { kind: GitBranchTargetKind.Session, sessionId }
      : projectId !== null
        ? { kind: GitBranchTargetKind.Project, projectId, workspace: pickedFolder }
        : null;
  return <GitBranchPicker target={target} running={running} />;
}

export function SessionGitBranchPicker({ sessionId, label, running }: { sessionId: string; label: string; running: boolean }) {
  return <GitBranchPicker target={{ kind: GitBranchTargetKind.Session, sessionId }} running={running} rowLabel={label} />;
}

function GitBranchPicker({ target, running, rowLabel }: { target: GitBranchTarget | null; running: boolean; rowLabel?: string }) {
  const { list, state, pending, readError, dispatch, pick } = useGitBranches(target, running, rowLabel !== undefined);
  const search = useRef<HTMLInputElement>(null);
  const view = gitBranchChipView(list, state, running);
  const label = rowLabel ?? view?.label;
  if (label === undefined) return null;
  const sessionId = target?.kind === GitBranchTargetKind.Session ? target.sessionId : "";
  const trigger = rowLabel === undefined
    ? <InputGroupButton type="button" size="xs" className={GIT_BRANCH_CHIP_SIZE} aria-label={view?.ariaLabel} data-slot="git-branch-chip" data-session-id={sessionId} />
    : <button type="button" className="flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-sm text-left text-primary hover:underline focus-visible:outline focus-visible:outline-offset-[-1px] [&>svg]:size-3 [&>svg]:shrink-0" aria-label={`Open Git branches: ${rowLabel}`} data-slot="session-branch-action" />;
  return (
    <Popover open={state.phase !== GitBranchPhase.Closed} onOpenChange={(open) => dispatch({ kind: open ? GitBranchEventKind.Opened : GitBranchEventKind.Closed })}>
      <Tip label={view?.tip ?? `Git branches: ${label}`}>
        <PopoverTrigger render={trigger}>
          <GitBranchIcon aria-hidden="true" />
          <FadeText className="min-w-0">{label}</FadeText>
        </PopoverTrigger>
      </Tip>
      <PopoverContent side={rowLabel === undefined ? "top" : "right"} align="start" initialFocus={search} className="w-[min(20rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
        <Command shouldFilter={false} data-slot="git-branch-list">
          <CommandInput ref={search} placeholder={SEARCH_BRANCHES_TEXT} aria-label={SEARCH_BRANCHES_TEXT} value={state.phase === GitBranchPhase.Closed ? "" : state.query} onValueChange={(query) => dispatch({ kind: GitBranchEventKind.QueryChanged, query })} />
          <CommandList scrollbar>
            {pending ? <p role="status" className="px-3 py-2 text-xs text-muted-foreground">Loading Git branches</p> : null}
            {readError !== null && view === null ? <p role="alert" className="px-3 py-2 text-xs text-destructive">{messageOf(readError)}</p> : null}
            {!pending && readError === null && (view === null || view.empty) ? <CommandEmpty>{NO_BRANCHES_TEXT}</CommandEmpty> : null}
            {view?.repos.map((repo) =>
              repo.rows.length === 0 ? null : (
                <CommandGroup key={repo.path} {...(view.grouped ? { heading: repo.name } : {})}>
                  {repo.rows.map((row) => (
                    <GitBranchRow key={row.name} repo={repo.path} row={row} onPick={pick} />
                  ))}
                </CommandGroup>
              ),
            )}
          </CommandList>
          {view?.info == null ? null : (
            <div data-slot="git-branch-info" className="border-t px-3 py-2 text-xs text-muted-foreground">
              {view.info}
            </div>
          )}
          {view?.error == null ? null : (
            <div role="alert" data-slot="git-branch-error" className="border-t px-3 py-2 text-xs text-destructive">
              {view.error}
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
