import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

/** The parts of `projects.workspaces.list` the rows read. */
export interface WorkspaceListItem {
  readonly name: string;
  readonly phase: TaskFolderPhase;
  readonly sessions: readonly string[];
  readonly repos: readonly { readonly name: string; readonly branch: string | null; readonly dirty: boolean; readonly unmerged?: boolean }[];
}

/** The parts of `projects.workspaces.status` the rows read. */
export interface WorkspaceStatusItem {
  readonly name: string;
  readonly repos: readonly {
    readonly name: string;
    readonly dirtyCount: number;
    readonly ahead: number | null;
    readonly behind: number | null;
  }[];
}

export interface WorkspaceRepoRow {
  readonly name: string;
  readonly branch: string | null;
  readonly dirty: boolean;
  /** Null when the count is not known: no badge. */
  readonly ahead: number | null;
  readonly behind: number | null;
}

export interface WorkspaceRow {
  readonly name: string;
  readonly phase: TaskFolderPhase;
  /** The badge text of a folder that is not Ready; null for Ready. */
  readonly phaseLabel: string | null;
  readonly repos: readonly WorkspaceRepoRow[];
  readonly sessionCount: number;
}

const PHASE_LABELS: Record<TaskFolderPhase, string | null> = {
  [TaskFolderPhase.Creating]: "Creating",
  [TaskFolderPhase.Ready]: null,
  [TaskFolderPhase.RollingBack]: "Rolling back",
  [TaskFolderPhase.Removing]: "Removing",
  [TaskFolderPhase.Missing]: "Missing",
};

/** The rows of the Workspaces tab: the list merged with the git status by folder name, then by repo name, sorted by name. */
export function workspaceRows(list: readonly WorkspaceListItem[], status: readonly WorkspaceStatusItem[] | null | undefined): WorkspaceRow[] {
  const byName = new Map((status ?? []).map((item) => [item.name, item]));
  return list
    .map((item): WorkspaceRow => {
      const repoStatus = new Map((byName.get(item.name)?.repos ?? []).map((repo) => [repo.name, repo]));
      return {
        name: item.name,
        phase: item.phase,
        phaseLabel: PHASE_LABELS[item.phase],
        repos: item.repos.map((repo) => {
          const git = repoStatus.get(repo.name);
          return {
            name: repo.name,
            branch: repo.branch,
            dirty: git ? git.dirtyCount > 0 : repo.dirty,
            ahead: git?.ahead ?? null,
            behind: git?.behind ?? null,
          };
        }),
        sessionCount: item.sessions.length,
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
