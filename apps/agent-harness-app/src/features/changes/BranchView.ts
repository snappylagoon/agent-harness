import type { MethodResult } from "@agent-harness/client-sdk";

import { countsText, offMessage, statusLabel } from "./Changes";


type ListResult = MethodResult<"sessions.branch_changes.list">;
export type BranchRepo = Exclude<ListResult, { off: string }>["repos"][number];
export type BranchFile = BranchRepo["files"][number];

export const BranchViewState = {
  Loading: "loading",
  Ready: "ready",
  Truncated: "truncated",
  Error: "error",
} as const;
export type BranchViewState = (typeof BranchViewState)[keyof typeof BranchViewState];

export type BranchViewModel =
  | { readonly state: typeof BranchViewState.Loading; readonly requestId: number }
  | { readonly state: typeof BranchViewState.Ready; readonly requestId: number; readonly repos: readonly BranchRepo[] }
  | { readonly state: typeof BranchViewState.Truncated; readonly requestId: number; readonly repos: readonly BranchRepo[]; readonly omitted: number }
  | { readonly state: typeof BranchViewState.Error; readonly requestId: number; readonly message: string };

export const BranchEventKind = {
  Requested: "requested",
  Loaded: "loaded",
  Failed: "failed",
  Refreshed: "refreshed",
} as const;

export type BranchEvent =
  | { readonly kind: typeof BranchEventKind.Requested; readonly requestId: number }
  | { readonly kind: typeof BranchEventKind.Loaded; readonly requestId: number; readonly answer: ListResult }
  | { readonly kind: typeof BranchEventKind.Failed; readonly requestId: number; readonly error: unknown }
  | { readonly kind: typeof BranchEventKind.Refreshed; readonly requestId: number };

export const INITIAL_BRANCH_VIEW: BranchViewModel = { state: BranchViewState.Loading, requestId: 0 };

const BRANCH_OFF_TEXT: Readonly<Record<string, string>> = {
  no_folder: "This session has no workspace, so there is no branch to compare.",
};

export const branchOffMessage = (reason: string, detail?: string): string => BRANCH_OFF_TEXT[reason] ?? offMessage(reason, detail);

const failureMessage = (error: unknown): string => (error instanceof Error && error.message !== "" ? error.message : "The branch changes could not be read.");

const omittedOf = (repos: readonly BranchRepo[]): number => repos.reduce((sum, repo) => sum + (repo.truncated ? repo.omitted : 0), 0);

function loaded(requestId: number, answer: ListResult): BranchViewModel {
  if ("off" in answer) {
    return { state: BranchViewState.Error, requestId, message: branchOffMessage(answer.off, answer.detail) };
  }
  const omitted = omittedOf(answer.repos);
  return answer.repos.some((repo) => repo.truncated)
    ? { state: BranchViewState.Truncated, requestId, repos: answer.repos, omitted }
    : { state: BranchViewState.Ready, requestId, repos: answer.repos };
}

export function branchViewReducer(state: BranchViewModel, event: BranchEvent): BranchViewModel {
  switch (event.kind) {
    case BranchEventKind.Requested:
      return { state: BranchViewState.Loading, requestId: event.requestId };
    case BranchEventKind.Refreshed:
      return state.state === BranchViewState.Ready || state.state === BranchViewState.Truncated ? { ...state, requestId: event.requestId } : { state: BranchViewState.Loading, requestId: event.requestId };
    case BranchEventKind.Loaded:
      return event.requestId === state.requestId ? loaded(event.requestId, event.answer) : state;
    case BranchEventKind.Failed:
      return event.requestId === state.requestId ? { state: BranchViewState.Error, requestId: event.requestId, message: failureMessage(event.error) } : state;
    default: {
      const never: never = event;
      return never;
    }
  }
}

export type BranchRow = { readonly path: string; readonly status: string; readonly counts: string };

export const branchRows = (repo: Pick<BranchRepo, "files">): BranchRow[] => repo.files.map((file) => ({ path: file.path, status: statusLabel(file), counts: countsText(file) }));

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

export function branchSummary(repo: Pick<BranchRepo, "files" | "truncated" | "omitted">): string {
  const counted = repo.files.some((file) => file.added !== null);
  const added = repo.files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const removed = repo.files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  if (repo.files.length === 0 && !repo.truncated) {
    return "no changes";
  }
  if (repo.truncated) {
    return `${repo.files.length} of ${repo.files.length + repo.omitted} files (list cut)`;
  }
  return `${plural(repo.files.length, "file")} ${counted ? `+${added} -${removed}` : "binary"}`;
}

export const truncatedMarker = (omitted: number): string => `${plural(omitted, "file")} not shown: the list is cut.`;

export const ChangesMode = {
  Turns: "turns",
  Branch: "branch",
} as const;
export type ChangesMode = (typeof ChangesMode)[keyof typeof ChangesMode];
