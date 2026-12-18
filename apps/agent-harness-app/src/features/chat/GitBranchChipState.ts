import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import { STATUS_WORKSPACE_CHIP } from "./ComposerCompact";
import type { GitBranchList, GitBranchRow, GitRepoBranches } from "../../client/GitBranches";

// The git branch chip of the composer status row (docs/APP.md, "Composer status row"). Pure state and view model, no React.
//
// States (one popover, one phase at a time):
//   Closed    --Opened-->        Open{query}
//   Open      --QueryChanged-->  Open{query}            --Closed--> Closed
//   Open      --Picked-->        Switching{repo, branch, requestId}     (only when no turn runs and the row is free and not the current one)
//   Switching --Switched-->      Closed                 (the newest request only: an older answer is stale and ignored)
//   Switching --SwitchFailed-->  Failed{message}        (the newest request only)
//   Switching --Closed-->        Switching              (the host call cannot be canceled: the popover closes when the call ends)
//   Failed    --Picked-->        Switching              --QueryChanged--> Open   --Closed--> Closed
// A running turn is not a phase: it comes in as a fact (`running`), and it turns every pick into nothing and every row off.

export const GIT_BRANCH_CHIP_SIZE = STATUS_WORKSPACE_CHIP;
export const WAIT_FOR_AGENT_TEXT = "Wait for the agent to finish.";
export const SEARCH_BRANCHES_TEXT = "Search branches";
export const NO_BRANCHES_TEXT = "No branches found";
export const DETACHED_LABEL = "Detached";

export const GitBranchPhase = { Closed: "closed", Open: "open", Switching: "switching", Failed: "failed" } as const;
export type GitBranchPhase = (typeof GitBranchPhase)[keyof typeof GitBranchPhase];

export type GitBranchState =
  | { readonly phase: typeof GitBranchPhase.Closed }
  | { readonly phase: typeof GitBranchPhase.Open; readonly query: string }
  | { readonly phase: typeof GitBranchPhase.Switching; readonly query: string; readonly repo: string; readonly branch: string; readonly requestId: number }
  | { readonly phase: typeof GitBranchPhase.Failed; readonly query: string; readonly message: string };

export const INITIAL_GIT_BRANCH_STATE: GitBranchState = { phase: GitBranchPhase.Closed };

export const GitBranchEventKind = { Opened: "opened", Closed: "closed", QueryChanged: "query_changed", Picked: "picked", Switched: "switched", SwitchFailed: "switch_failed" } as const;
export type GitBranchEventKind = (typeof GitBranchEventKind)[keyof typeof GitBranchEventKind];

export type GitBranchEvent =
  | { readonly kind: typeof GitBranchEventKind.Opened }
  | { readonly kind: typeof GitBranchEventKind.Closed }
  | { readonly kind: typeof GitBranchEventKind.QueryChanged; readonly query: string }
  | { readonly kind: typeof GitBranchEventKind.Picked; readonly repo: string; readonly branch: string; readonly requestId: number }
  | { readonly kind: typeof GitBranchEventKind.Switched; readonly requestId: number }
  | { readonly kind: typeof GitBranchEventKind.SwitchFailed; readonly requestId: number; readonly message: string };

/** What the reducer reads and does not own: whether a turn runs, and whether a row may be picked (free and not the current one). */
export type GitBranchFacts = { readonly running: boolean; readonly pickable: (repo: string, branch: string) => boolean };

const queryOf = (state: GitBranchState): string => (state.phase === GitBranchPhase.Closed ? "" : state.query);

export function reduceGitBranch(state: GitBranchState, event: GitBranchEvent, facts: GitBranchFacts): GitBranchState {
  switch (event.kind) {
    case GitBranchEventKind.Opened:
      return state.phase === GitBranchPhase.Closed ? { phase: GitBranchPhase.Open, query: "" } : state;
    case GitBranchEventKind.Closed:
      return state.phase === GitBranchPhase.Switching ? state : INITIAL_GIT_BRANCH_STATE;
    case GitBranchEventKind.QueryChanged:
      return state.phase === GitBranchPhase.Closed || state.phase === GitBranchPhase.Switching ? state : { phase: GitBranchPhase.Open, query: event.query };
    case GitBranchEventKind.Picked:
      if (state.phase === GitBranchPhase.Closed || state.phase === GitBranchPhase.Switching || facts.running || !facts.pickable(event.repo, event.branch)) return state;
      return { phase: GitBranchPhase.Switching, query: queryOf(state), repo: event.repo, branch: event.branch, requestId: event.requestId };
    case GitBranchEventKind.Switched:
      return state.phase === GitBranchPhase.Switching && state.requestId === event.requestId ? INITIAL_GIT_BRANCH_STATE : state;
    case GitBranchEventKind.SwitchFailed:
      return state.phase === GitBranchPhase.Switching && state.requestId === event.requestId ? { phase: GitBranchPhase.Failed, query: state.query, message: event.message } : state;
  }
}

/** What a refusal of `sessions.branches.switch` says; any other failure keeps the host's own message. */
const REFUSALS: Readonly<Record<string, string>> = {
  [AiErrorCode.BranchNotFound]: "That branch no longer exists.",
  [AiErrorCode.BranchCheckedOutElsewhere]: "Another worktree has that branch checked out.",
  [AiErrorCode.WorkingTreeDirty]: "Commit or stash your changes before switching branches.",
  [AiErrorCode.SwitchBusy]: WAIT_FOR_AGENT_TEXT,
};

export function gitBranchFailureText(code: string | null, message: string): string {
  return (code === null ? undefined : REFUSALS[code]) ?? message;
}

const lastPart = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").pop() ?? path;

export type GitBranchRowView = {
  readonly name: string;
  readonly current: boolean;
  readonly takenBy: string | null;
  /** Written for a row another worktree holds. */
  readonly reason: string | null;
  readonly disabled: boolean;
  readonly switching: boolean;
};
export type GitRepoView = { readonly path: string; readonly name: string; readonly rows: readonly GitBranchRowView[] };
export type GitBranchChipView = {
  readonly label: string;
  readonly ariaLabel: string;
  readonly tip: string;
  readonly repos: readonly GitRepoView[];
  /** A group header is drawn only when the session works in more than one repo. */
  readonly grouped: boolean;
  readonly info: string | null;
  readonly empty: boolean;
  readonly error: string | null;
  readonly canSwitch: boolean;
};

const labelOf = (repo: GitRepoBranches): string => repo.current ?? DETACHED_LABEL;
const rank = (row: GitBranchRow): number => (row.current ? 0 : row.checkedOutIn === null ? 1 : 2);

/** The branch the chip shows: the first repo's, and how many more repos the session works in. */
export function gitBranchLabel(repos: readonly GitRepoBranches[]): string {
  const first = repos[0];
  if (first === undefined) return "";
  return repos.length === 1 ? labelOf(first) : `${labelOf(first)} +${repos.length - 1}`;
}

/** The chip, or null when the session works in no git repo. */
export function gitBranchChipView(list: GitBranchList | undefined, state: GitBranchState, running: boolean): GitBranchChipView | null {
  if (list === undefined || list.repos.length === 0) return null;
  const needle = queryOf(state).trim().toLowerCase();
  const switching = state.phase === GitBranchPhase.Switching;
  const repos = list.repos.map((repo): GitRepoView => ({
    path: repo.path,
    name: lastPart(repo.path),
    rows: repo.branches
      .filter((row) => needle === "" || row.name.toLowerCase().includes(needle))
      .map((row, index) => ({ row, index }))
      .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
      .map(({ row }) => ({
        name: row.name,
        current: row.current,
        takenBy: row.checkedOutIn,
        reason: row.checkedOutIn === null ? null : `Checked out in ${row.checkedOutIn}`,
        disabled: running || switching || row.checkedOutIn !== null,
        switching: state.phase === GitBranchPhase.Switching && state.repo === repo.path && state.branch === row.name,
      })),
  }));
  const label = gitBranchLabel(list.repos);
  return {
    label,
    ariaLabel: `Git branch: ${label}`,
    tip: list.repos.length === 1 ? `Git branch: ${label}` : `Git branches: ${list.repos.map((repo) => `${lastPart(repo.path)} ${labelOf(repo)}`).join(", ")}`,
    repos,
    grouped: list.repos.length > 1,
    info: running ? WAIT_FOR_AGENT_TEXT : null,
    empty: repos.every((repo) => repo.rows.length === 0),
    error: state.phase === GitBranchPhase.Failed ? state.message : null,
    canSwitch: !running && !switching,
  };
}

/** Whether a row may be picked: free of other worktrees and not the branch the repo is on. */
export function pickableIn(list: GitBranchList | undefined): GitBranchFacts["pickable"] {
  return (repo, branch) => {
    const row = list?.repos.find((one) => one.path === repo)?.branches.find((one) => one.name === branch);
    return row !== undefined && !row.current && row.checkedOutIn === null;
  };
}

export const NEW_SESSION_BRANCH_TIP = "Switch the branch after the session starts.";

/** A repo of the project (or of the task folder picked) as the new session will find it: its name and the branch it was last found on. */
export type KnownBranch = { readonly name: string; readonly branch: string | null };

/** The read-only chip of a session not started yet: the branch(es) of the project root repos, or of the task folder picked; null when none is known. */
export function newSessionBranchView(repos: readonly KnownBranch[]): { readonly label: string; readonly ariaLabel: string; readonly tip: string } | null {
  const known = repos.flatMap((repo) => (repo.branch === null ? [] : [{ name: repo.name, branch: repo.branch }]));
  const first = known[0];
  if (first === undefined) return null;
  const label = known.length === 1 ? first.branch : `${first.branch} +${known.length - 1}`;
  const detail = known.length === 1 ? `Git branch: ${label}` : `Git branches: ${known.map((repo) => `${repo.name} ${repo.branch}`).join(", ")}`;
  return { label, ariaLabel: detail, tip: `${detail}. ${NEW_SESSION_BRANCH_TIP}` };
}
