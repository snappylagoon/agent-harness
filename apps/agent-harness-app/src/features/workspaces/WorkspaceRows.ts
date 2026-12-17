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

/** The `external` entries of `projects.workspaces.list`: git worktrees made outside the app. */
export interface ExternalWorktreeItem {
  readonly repo: string;
  readonly path: string;
  readonly branch: string | null;
  readonly head: string;
  readonly detached: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
  /** The main worktree of the repository. Absent from an older host. */
  readonly main?: boolean;
  /** A bare repository: no files to open. Absent from an older host. */
  readonly bare?: boolean;
}

/** The fixed texts of the read-only section (STE). */
export const EXTERNAL_SECTION_LABEL = "Other worktrees";
export const EXTERNAL_SECTION_HINT = "Made outside the app. Read-only.";
export const EXTERNAL_BADGE = "external";
export const DETACHED_LABEL = "detached HEAD";
export const BARE_LABEL = "bare repository";

export interface ExternalRow {
  readonly repo: string;
  readonly branchLabel: string;
  readonly path: string;
  /** Text badges in order: always `external`, then `main`, `bare`, `locked` and `prunable` when true. */
  readonly badges: readonly string[];
}

/** The read-only rows of the other worktrees, sorted by repo, then by path. */
export function externalRows(items: readonly ExternalWorktreeItem[]): ExternalRow[] {
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return items
    .map((item): ExternalRow => ({
      repo: item.repo,
      branchLabel: item.branch ?? (item.bare === true ? BARE_LABEL : DETACHED_LABEL),
      path: item.path,
      badges: [EXTERNAL_BADGE, ...(item.main === true ? ["main"] : []), ...(item.bare === true ? ["bare"] : []), ...(item.locked ? ["locked"] : []), ...(item.prunable ? ["prunable"] : [])],
    }))
    .sort((a, b) => order(a.repo, b.repo) || order(a.path, b.path));
}

/** What the host could not do while it listed the other worktrees, as one line; null when it had nothing to say. */
export function warningLine(warnings: readonly string[] | undefined): string | null {
  const lines = (warnings ?? []).map((line) => line.trim()).filter((line) => line !== "");
  return lines.length === 0 ? null : lines.join(" ");
}

/** A path of at most `max` characters: the middle becomes an ellipsis. The full path stays in the title. */
export function middleTruncate(path: string, max: number): string {
  if (path.length <= max || max < 2) return path;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${path.slice(0, head)}\u2026${path.slice(path.length - (keep - head))}`;
}

export type WorkspacesView =
  | { readonly kind: "empty" }
  | { readonly kind: "rows"; readonly managed: readonly WorkspaceRow[]; readonly external: readonly ExternalRow[] };

/** The empty state shows only when both lists are empty. */
export function workspacesView(managed: readonly WorkspaceRow[], external: readonly ExternalRow[]): WorkspacesView {
  return managed.length === 0 && external.length === 0 ? { kind: "empty" } : { kind: "rows", managed, external };
}
