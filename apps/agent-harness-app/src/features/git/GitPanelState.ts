import { assertNever } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import type { GitFile } from "../../client/Git";

/**
 * State of the Changes tab.
 *
 * Commit lifecycle (one owner, `commit`):
 *   idle --GenerateStarted--> generating --Generated--> idle (message filled)
 *   generating --GenerateFailed--> failed;  generating --MessageChanged--> idle (the late answer is stale)
 *   idle|failed --CommitStarted--> committing --Committed--> idle (message cleared)
 *   committing --CommitFailed--> failed;  failed --MessageChanged|FailureDismissed--> idle
 * An answer with another request id than the running one is stale and is ignored.
 */

export const GitFilter = { All: "all", Staged: "staged", Unstaged: "unstaged", Untracked: "untracked" } as const;
export type GitFilter = (typeof GitFilter)[keyof typeof GitFilter];

export const GitViewMode = { List: "list", Tree: "tree" } as const;
export type GitViewMode = (typeof GitViewMode)[keyof typeof GitViewMode];

export const GitSection = { Staged: "staged", Changes: "changes" } as const;
export type GitSection = (typeof GitSection)[keyof typeof GitSection];

export const GitDialogPhase = { None: "none", Discard: "discard", Amend: "amend" } as const;
export type GitDialog =
  | { readonly phase: typeof GitDialogPhase.None }
  | { readonly phase: typeof GitDialogPhase.Discard; readonly paths: readonly string[]; readonly includeUntracked: boolean; readonly label: string }
  | { readonly phase: typeof GitDialogPhase.Amend };

export const GitCommitPhase = { Idle: "idle", Generating: "generating", Committing: "committing", Failed: "failed" } as const;
export type GitCommit =
  | { readonly phase: typeof GitCommitPhase.Idle }
  | { readonly phase: typeof GitCommitPhase.Generating; readonly requestId: number }
  | { readonly phase: typeof GitCommitPhase.Committing; readonly requestId: number }
  | { readonly phase: typeof GitCommitPhase.Failed; readonly message: string };

export type GitPanelState = {
  readonly filter: GitFilter;
  /** `null`: the search box is hidden. */
  readonly search: string | null;
  readonly mode: GitViewMode;
  readonly collapsedFolders: ReadonlySet<string>;
  readonly collapsedSections: ReadonlySet<GitSection>;
  readonly message: string;
  readonly dialog: GitDialog;
  readonly commit: GitCommit;
};

export const INITIAL_GIT_PANEL_STATE: GitPanelState = {
  filter: GitFilter.All,
  search: null,
  mode: GitViewMode.List,
  collapsedFolders: new Set(),
  collapsedSections: new Set(),
  message: "",
  dialog: { phase: GitDialogPhase.None },
  commit: { phase: GitCommitPhase.Idle },
};

export const GitPanelEventKind = {
  FilterChanged: "filter_changed",
  SearchToggled: "search_toggled",
  SearchChanged: "search_changed",
  ModeChanged: "mode_changed",
  FolderToggled: "folder_toggled",
  SectionToggled: "section_toggled",
  MessageChanged: "message_changed",
  DiscardRequested: "discard_requested",
  AmendRequested: "amend_requested",
  DialogDismissed: "dialog_dismissed",
  GenerateStarted: "generate_started",
  Generated: "generated",
  GenerateFailed: "generate_failed",
  CommitStarted: "commit_started",
  Committed: "committed",
  CommitFailed: "commit_failed",
  FailureDismissed: "failure_dismissed",
  RepoChanged: "repo_changed",
} as const;
type Kind = typeof GitPanelEventKind;

export type GitPanelEvent =
  | { readonly kind: Kind["FilterChanged"]; readonly filter: GitFilter }
  | { readonly kind: Kind["SearchToggled"] }
  | { readonly kind: Kind["SearchChanged"]; readonly query: string }
  | { readonly kind: Kind["ModeChanged"]; readonly mode: GitViewMode }
  | { readonly kind: Kind["FolderToggled"]; readonly key: string }
  | { readonly kind: Kind["SectionToggled"]; readonly section: GitSection }
  | { readonly kind: Kind["MessageChanged"]; readonly message: string }
  | { readonly kind: Kind["DiscardRequested"]; readonly paths: readonly string[]; readonly includeUntracked: boolean; readonly label: string }
  | { readonly kind: Kind["AmendRequested"] }
  | { readonly kind: Kind["DialogDismissed"] }
  | { readonly kind: Kind["GenerateStarted"]; readonly requestId: number }
  | { readonly kind: Kind["Generated"]; readonly requestId: number; readonly message: string }
  | { readonly kind: Kind["GenerateFailed"]; readonly requestId: number; readonly message: string }
  | { readonly kind: Kind["CommitStarted"]; readonly requestId: number }
  | { readonly kind: Kind["Committed"]; readonly requestId: number }
  | { readonly kind: Kind["CommitFailed"]; readonly requestId: number; readonly message: string }
  | { readonly kind: Kind["FailureDismissed"] }
  | { readonly kind: Kind["RepoChanged"] };

const toggled = <T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> => {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
};

const runs = (commit: GitCommit, requestId: number, phase: typeof GitCommitPhase.Generating | typeof GitCommitPhase.Committing): boolean =>
  commit.phase === phase && commit.requestId === requestId;

export function reduceGitPanel(state: GitPanelState, event: GitPanelEvent): GitPanelState {
  switch (event.kind) {
    case GitPanelEventKind.FilterChanged:
      return state.filter === event.filter ? state : { ...state, filter: event.filter };
    case GitPanelEventKind.SearchToggled:
      return { ...state, search: state.search === null ? "" : null };
    case GitPanelEventKind.SearchChanged:
      return state.search === null ? state : { ...state, search: event.query };
    case GitPanelEventKind.ModeChanged:
      return state.mode === event.mode ? state : { ...state, mode: event.mode };
    case GitPanelEventKind.FolderToggled:
      return { ...state, collapsedFolders: toggled(state.collapsedFolders, event.key) };
    case GitPanelEventKind.SectionToggled:
      return { ...state, collapsedSections: toggled(state.collapsedSections, event.section) };
    case GitPanelEventKind.MessageChanged:
      if (state.commit.phase === GitCommitPhase.Committing) return state;
      // Typing cancels a running generation (its answer becomes stale) and clears an earlier failure.
      return { ...state, message: event.message, commit: state.commit.phase === GitCommitPhase.Idle ? state.commit : { phase: GitCommitPhase.Idle } };
    case GitPanelEventKind.DiscardRequested:
      return state.commit.phase === GitCommitPhase.Committing ? state : { ...state, dialog: { phase: GitDialogPhase.Discard, paths: event.paths, includeUntracked: event.includeUntracked, label: event.label } };
    case GitPanelEventKind.AmendRequested:
      return state.commit.phase === GitCommitPhase.Committing ? state : { ...state, dialog: { phase: GitDialogPhase.Amend } };
    case GitPanelEventKind.DialogDismissed:
      return state.dialog.phase === GitDialogPhase.None ? state : { ...state, dialog: { phase: GitDialogPhase.None } };
    case GitPanelEventKind.GenerateStarted:
      return state.commit.phase === GitCommitPhase.Idle || state.commit.phase === GitCommitPhase.Failed ? { ...state, commit: { phase: GitCommitPhase.Generating, requestId: event.requestId } } : state;
    case GitPanelEventKind.Generated:
      return runs(state.commit, event.requestId, GitCommitPhase.Generating) ? { ...state, message: event.message, commit: { phase: GitCommitPhase.Idle } } : state;
    case GitPanelEventKind.GenerateFailed:
      return runs(state.commit, event.requestId, GitCommitPhase.Generating) ? { ...state, commit: { phase: GitCommitPhase.Failed, message: event.message } } : state;
    case GitPanelEventKind.CommitStarted:
      return state.commit.phase === GitCommitPhase.Idle || state.commit.phase === GitCommitPhase.Failed ? { ...state, commit: { phase: GitCommitPhase.Committing, requestId: event.requestId } } : state;
    case GitPanelEventKind.Committed:
      return runs(state.commit, event.requestId, GitCommitPhase.Committing) ? { ...state, message: "", commit: { phase: GitCommitPhase.Idle } } : state;
    case GitPanelEventKind.CommitFailed:
      return runs(state.commit, event.requestId, GitCommitPhase.Committing) ? { ...state, commit: { phase: GitCommitPhase.Failed, message: event.message } } : state;
    case GitPanelEventKind.FailureDismissed:
      return state.commit.phase === GitCommitPhase.Failed ? { ...state, commit: { phase: GitCommitPhase.Idle } } : state;
    case GitPanelEventKind.RepoChanged:
      return { ...INITIAL_GIT_PANEL_STATE, filter: state.filter, mode: state.mode };
    default:
      return assertNever(event, "git panel event");
  }
}

/** Derived facts, never stored. */
export const isGenerating = (state: GitPanelState): boolean => state.commit.phase === GitCommitPhase.Generating;
export const isCommitting = (state: GitPanelState): boolean => state.commit.phase === GitCommitPhase.Committing;
export const failureOf = (state: GitPanelState): string | null => (state.commit.phase === GitCommitPhase.Failed ? state.commit.message : null);

// ---- pure helpers on the status of one repo ----

export const isStaged = (file: GitFile): boolean => file.stagedStatus !== null && file.stagedStatus !== "untracked";
export const isUnstaged = (file: GitFile): boolean => file.unstagedStatus !== null;
export const isUntracked = (file: GitFile): boolean => file.unstagedStatus === "untracked";

export function matchesFilter(file: GitFile, filter: GitFilter): boolean {
  switch (filter) {
    case GitFilter.All:
      return true;
    case GitFilter.Staged:
      return isStaged(file);
    case GitFilter.Unstaged:
      return isUnstaged(file) && !isUntracked(file);
    case GitFilter.Untracked:
      return isUntracked(file);
    default:
      return assertNever(filter, "git filter");
  }
}

export function filterFiles(files: readonly GitFile[], filter: GitFilter, search: string | null): GitFile[] {
  const needle = (search ?? "").trim().toLowerCase();
  return files.filter((file) => matchesFilter(file, filter) && (needle === "" || file.path.toLowerCase().includes(needle)));
}

export type GitSections = { readonly staged: readonly GitFile[]; readonly changes: readonly GitFile[] };

/** A file with both kinds of change appears in both sections. */
export function sectionsOf(files: readonly GitFile[]): GitSections {
  return { staged: files.filter(isStaged), changes: files.filter(isUnstaged) };
}

export const filterLabel = (filter: GitFilter): string => {
  switch (filter) {
    case GitFilter.All:
      return "All changes";
    case GitFilter.Staged:
      return "Staged";
    case GitFilter.Unstaged:
      return "Unstaged";
    case GitFilter.Untracked:
      return "Untracked";
    default:
      return assertNever(filter, "git filter");
  }
};

const LETTERS: Readonly<Record<NonNullable<GitFile["stagedStatus"]>, string>> = {
  added: "A", modified: "M", deleted: "D", renamed: "R", copied: "C", type_changed: "T", untracked: "U", conflicted: "!",
};

/** The one-letter badge of a file in a section: `U` for untracked. */
export function statusLetter(file: GitFile, section: GitSection): string {
  const status = section === GitSection.Staged ? file.stagedStatus : file.unstagedStatus;
  return status === null ? "" : LETTERS[status];
}

export const dirOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export type GitRow =
  | { readonly kind: "folder"; readonly key: string; readonly name: string; readonly depth: number; readonly collapsed: boolean }
  | { readonly kind: "file"; readonly file: GitFile; readonly depth: number };

/** List mode: one row per file. Tree mode: folders (collapsible) before files, folders and files sorted by name. */
export function rowsOf(files: readonly GitFile[], mode: GitViewMode, section: GitSection, collapsed: ReadonlySet<string>): GitRow[] {
  if (mode === GitViewMode.List) return files.map((file) => ({ kind: "file", file, depth: 0 }));
  type Node = { folders: Map<string, Node>; files: GitFile[] };
  const root: Node = { folders: new Map(), files: [] };
  for (const file of files) {
    let node = root;
    for (const part of dirOf(file.path).split("/").filter((one) => one !== "")) {
      let next = node.folders.get(part);
      if (next === undefined) {
        next = { folders: new Map(), files: [] };
        node.folders.set(part, next);
      }
      node = next;
    }
    node.files.push(file);
  }
  const rows: GitRow[] = [];
  const walk = (node: Node, prefix: string, depth: number): void => {
    for (const [name, child] of [...node.folders].sort(([a], [b]) => a.localeCompare(b))) {
      const path = prefix === "" ? name : `${prefix}/${name}`;
      const key = `${section}:${path}`;
      const isCollapsed = collapsed.has(key);
      rows.push({ kind: "folder", key, name, depth, collapsed: isCollapsed });
      if (!isCollapsed) walk(child, path, depth + 1);
    }
    for (const file of [...node.files].sort((a, b) => nameOf(a.path).localeCompare(nameOf(b.path)))) rows.push({ kind: "file", file, depth });
  };
  walk(root, "", 0);
  return rows;
}

export const GitPrimary = { StageAll: "stage_all", Commit: "commit", None: "none" } as const;
export type GitPrimary = (typeof GitPrimary)[keyof typeof GitPrimary];

/** `+ Stage All` while nothing is staged, `Commit` once something is. */
export function primaryAction(files: readonly GitFile[]): GitPrimary {
  if (files.some(isStaged)) return GitPrimary.Commit;
  return files.some(isUnstaged) ? GitPrimary.StageAll : GitPrimary.None;
}

export const filterCount = (files: readonly GitFile[], filter: GitFilter): number => files.filter((file) => matchesFilter(file, filter)).length;

const REFUSALS: Readonly<Record<string, string>> = {
  [AiErrorCode.TurnInProgress]: "The agent is working in this folder. Wait for the turn to finish.",
  [AiErrorCode.NothingToCommit]: "Nothing is staged to commit.",
};

/** A readable text for a failed git call: known codes get a fixed sentence, the rest keep the host message. */
export const gitFailureText = (code: string | null, message: string): string => (code === null ? undefined : REFUSALS[code]) ?? message;

const WORDS: Readonly<Record<NonNullable<GitFile["stagedStatus"]>, string>> = {
  added: "Added", modified: "Modified", deleted: "Deleted", renamed: "Renamed", copied: "Copied", type_changed: "Type changed", untracked: "Untracked", conflicted: "Conflicted",
};

/** The spoken word of a file's status in a section, for screen readers. */
export function statusWord(file: GitFile, section: GitSection): string {
  const status = section === GitSection.Staged ? file.stagedStatus : file.unstagedStatus;
  return status === null ? "" : WORDS[status];
}

/** The inline `Create branch…` row of the branch switcher. */
export const BranchCreatePhase = { Idle: "idle", Creating: "creating", Failed: "failed" } as const;
export type BranchCreate =
  | { readonly phase: typeof BranchCreatePhase.Idle; readonly name: string }
  | { readonly phase: typeof BranchCreatePhase.Creating; readonly name: string }
  | { readonly phase: typeof BranchCreatePhase.Failed; readonly name: string; readonly message: string };
export const INITIAL_BRANCH_CREATE: BranchCreate = { phase: BranchCreatePhase.Idle, name: "" };

export const BranchCreateEventKind = { NameChanged: "name_changed", Submitted: "submitted", Created: "created", Failed: "failed" } as const;
export type BranchCreateEvent =
  | { readonly kind: typeof BranchCreateEventKind.NameChanged; readonly name: string }
  | { readonly kind: typeof BranchCreateEventKind.Submitted }
  | { readonly kind: typeof BranchCreateEventKind.Created }
  | { readonly kind: typeof BranchCreateEventKind.Failed; readonly message: string };

export function reduceBranchCreate(state: BranchCreate, event: BranchCreateEvent): BranchCreate {
  switch (event.kind) {
    case BranchCreateEventKind.NameChanged:
      return state.phase === BranchCreatePhase.Creating ? state : { phase: BranchCreatePhase.Idle, name: event.name };
    case BranchCreateEventKind.Submitted:
      return state.phase === BranchCreatePhase.Creating || state.name.trim() === "" ? state : { phase: BranchCreatePhase.Creating, name: state.name.trim() };
    case BranchCreateEventKind.Created:
      return state.phase === BranchCreatePhase.Creating ? INITIAL_BRANCH_CREATE : state;
    case BranchCreateEventKind.Failed:
      return state.phase === BranchCreatePhase.Creating ? { phase: BranchCreatePhase.Failed, name: state.name, message: event.message } : state;
    default:
      return assertNever(event, "branch create event");
  }
}
