import { FadeText } from "@/components/ui/fade-text";
import { useQuery } from "@tanstack/react-query";
import { GitBranchIcon } from "lucide-react";
import { useRef } from "react";

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandList } from "@/components/ui/command";
import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import { GitBranchRow } from "./GitBranchRow";
import { GIT_BRANCH_CHIP_SIZE, GitBranchEventKind, GitBranchPhase, NO_BRANCHES_TEXT, SEARCH_BRANCHES_TEXT, gitBranchChipView, newSessionBranchView } from "./GitBranchChipState";
import { useTaskFolderPick } from "./TaskFolderChip";
import { useGitBranches } from "./useGitBranches";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { Tip } from "../sidebar/Tip";

// The git branch chip of the composer status row, beside the task folder chip: the branch the session works on, and a popover to switch it (docs/APP.md, "Composer status row").
// A started session works on the branch of its folder: the project root repo(s), or its task folder's worktrees. A session not started yet shows the branch it will find, read only (the host switches a session's folder, so it needs the session).
// Only in a session that works in a git repo; a host that cannot list branches (older than the picker) answers unsupported and the chip is not there. While a turn runs the rows are off and the popover says to wait. The state and the texts are in `GitBranchChipState.ts`.

export function GitBranchChip({ sessionId, running }: { sessionId: string | null; running: boolean }) {
  return sessionId === null ? <NewSessionBranchChip /> : <StartedSessionBranchChip sessionId={sessionId} running={running} />;
}

/** The branch a new session will work on: the project root repos (or the task folder picked), not switchable until the session exists. */
function NewSessionBranchChip() {
  const client = useClient();
  const projectId = useSidebarProject();
  const pick = useTaskFolderPick();
  const enabled = projectId !== null;
  const project = useQuery({ queryKey: keys.projects.get(projectId ?? ""), queryFn: () => client.projects.get({ projectId: projectId! }), enabled, retry: false });
  const folders = useQuery({ queryKey: keys.projects.workspaces(projectId ?? ""), queryFn: () => client.projects.workspaces.list({ projectId: projectId! }), enabled: enabled && pick !== null, retry: false });
  const known = pick === null ? (project.data?.repos ?? []).filter((repo) => repo.detected !== null).map((repo) => ({ name: repo.name, branch: repo.detected?.branch ?? null })) : (folders.data?.items.find((folder) => folder.name === pick)?.repos ?? []);
  const view = newSessionBranchView(known);
  if (view === null) return null;
  return (
    <Tip label={view.tip}>
      <InputGroupButton type="button" size="xs" className={GIT_BRANCH_CHIP_SIZE} aria-label={view.ariaLabel} aria-disabled="true" data-slot="git-branch-chip" data-state="read_only" data-session-id="">
        <GitBranchIcon aria-hidden="true" />
        <FadeText className="min-w-0">{view.label}</FadeText>
      </InputGroupButton>
    </Tip>
  );
}

function StartedSessionBranchChip({ sessionId, running }: { sessionId: string; running: boolean }) {
  const { list, state, dispatch, pick } = useGitBranches(sessionId, running);
  const search = useRef<HTMLInputElement>(null);
  const view = gitBranchChipView(list, state, running);
  if (view === null) return null;
  return (
    <Popover open={state.phase !== GitBranchPhase.Closed} onOpenChange={(open) => dispatch({ kind: open ? GitBranchEventKind.Opened : GitBranchEventKind.Closed })}>
      <Tip label={view.tip}>
        <PopoverTrigger render={<InputGroupButton type="button" size="xs" className={GIT_BRANCH_CHIP_SIZE} aria-label={view.ariaLabel} data-slot="git-branch-chip" data-session-id={sessionId} />}>
          <GitBranchIcon aria-hidden="true" />
          <FadeText className="min-w-0">{view.label}</FadeText>
        </PopoverTrigger>
      </Tip>
      <PopoverContent side="top" align="start" initialFocus={search} className="w-[min(20rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
        <Command shouldFilter={false} data-slot="git-branch-list">
          <CommandInput ref={search} placeholder={SEARCH_BRANCHES_TEXT} aria-label={SEARCH_BRANCHES_TEXT} value={state.phase === GitBranchPhase.Closed ? "" : state.query} onValueChange={(query) => dispatch({ kind: GitBranchEventKind.QueryChanged, query })} />
          <CommandList scrollbar>
            {view.empty ? <CommandEmpty>{NO_BRANCHES_TEXT}</CommandEmpty> : null}
            {view.repos.map((repo) =>
              repo.rows.length === 0 ? null : (
                <CommandGroup key={repo.path} {...(view.grouped ? { heading: repo.name } : {})}>
                  {repo.rows.map((row) => (
                    <GitBranchRow key={row.name} repo={repo.path} row={row} onPick={pick} />
                  ))}
                </CommandGroup>
              ),
            )}
          </CommandList>
          {view.info === null ? null : (
            <div data-slot="git-branch-info" className="border-t px-3 py-2 text-xs text-muted-foreground">
              {view.info}
            </div>
          )}
          {view.error === null ? null : (
            <div role="alert" data-slot="git-branch-error" className="border-t px-3 py-2 text-xs text-destructive">
              {view.error}
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
