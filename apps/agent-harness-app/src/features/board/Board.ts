import type { MethodResult } from "@agent-harness/client-sdk";
import { IssueLinkRole } from "@agent-harness/core/Issues";


export type BoardIssue = MethodResult<"issues.list">["items"][number];
export type IssueStateId = BoardIssue["state"];
export type IssueCloseReasonId = NonNullable<BoardIssue["closeReason"]>;

export const ISSUE_STATE = { Open: "open", InProgress: "in_progress", InReview: "in_review", Closed: "closed" } as const satisfies Record<string, IssueStateId>;
export const ISSUE_CLOSE_REASON = { Completed: "completed", NotPlanned: "not_planned", Duplicate: "duplicate" } as const satisfies Record<string, IssueCloseReasonId>;

export const ISSUE_ERROR = { Conflict: "issue_conflict", TransitionInvalid: "issue_transition_invalid" } as const;

export const BOARD_COLUMNS = [
  { id: ISSUE_STATE.Open, label: "Open" },
  { id: ISSUE_STATE.InProgress, label: "In progress" },
  { id: ISSUE_STATE.InReview, label: "In review" },
  { id: ISSUE_STATE.Closed, label: "Done" },
] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number]["id"];

export type MoveTarget = { readonly state: IssueStateId; readonly closeReason?: IssueCloseReasonId };

export const ISSUE_TRANSITIONS: Readonly<Record<IssueStateId, readonly IssueStateId[]>> = {
  [ISSUE_STATE.Open]: [ISSUE_STATE.InProgress, ISSUE_STATE.InReview, ISSUE_STATE.Closed],
  [ISSUE_STATE.InProgress]: [ISSUE_STATE.Open, ISSUE_STATE.InReview, ISSUE_STATE.Closed],
  [ISSUE_STATE.InReview]: [ISSUE_STATE.Open, ISSUE_STATE.InProgress, ISSUE_STATE.Closed],
  [ISSUE_STATE.Closed]: [ISSUE_STATE.Open, ISSUE_STATE.InProgress],
};

export type BoardScope = { readonly kind: "session"; readonly sessionId: string } | { readonly kind: "project"; readonly projectId: string };

export const scopeParams = (scope: BoardScope): { sessionId: string } | { projectId: string } =>
  scope.kind === "session" ? { sessionId: scope.sessionId } : { projectId: scope.projectId };

export const ISSUE_LABEL_KEY = "issue";

export function issueNumberOf(labels: Readonly<Record<string, string>> | null | undefined): number | null {
  const number = Number(labels?.[ISSUE_LABEL_KEY]);
  return Number.isInteger(number) && number > 0 ? number : null;
}

export function subtreeOf(issues: readonly BoardIssue[], ownNumber: number): BoardIssue[] {
  const root = issues.find((issue) => issue.number === ownNumber);
  if (root === undefined) {
    return [];
  }
  const ids = new Set([root.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const issue of issues) {
      if (!ids.has(issue.id) && issue.parentId !== null && ids.has(issue.parentId)) {
        ids.add(issue.id);
        grew = true;
      }
    }
  }
  return issues.filter((issue) => ids.has(issue.id));
}

export const ASSIGNMENT_TASKS = { Own: "own", Whole: "whole" } as const;
export type AssignmentTasksChoice = (typeof ASSIGNMENT_TASKS)[keyof typeof ASSIGNMENT_TASKS];

export type TasksScope =
  | { readonly kind: "all" }
  | { readonly kind: typeof ASSIGNMENT_TASKS.Own; readonly ownNumber: number }
  | { readonly kind: typeof ASSIGNMENT_TASKS.Whole; readonly switchable: boolean };

export function tasksScopeOf(isSubagent: boolean, ownNumber: number | null, choice: AssignmentTasksChoice): TasksScope {
  if (!isSubagent) {
    return { kind: "all" };
  }
  return ownNumber !== null && choice === ASSIGNMENT_TASKS.Own ? { kind: ASSIGNMENT_TASKS.Own, ownNumber } : { kind: ASSIGNMENT_TASKS.Whole, switchable: ownNumber !== null };
}

export const columnOf = (issue: Pick<BoardIssue, "state">): BoardColumn => issue.state;

export const isSetAside = (issue: Pick<BoardIssue, "state" | "closeReason">): boolean =>
  issue.state === ISSUE_STATE.Closed && issue.closeReason !== ISSUE_CLOSE_REASON.Completed;

export const moveTarget = (column: BoardColumn): MoveTarget =>
  column === ISSUE_STATE.Closed ? { state: ISSUE_STATE.Closed, closeReason: ISSUE_CLOSE_REASON.Completed } : { state: column };

export function canMove(issue: Pick<BoardIssue, "state">, to: BoardColumn): boolean {
  return ISSUE_TRANSITIONS[issue.state].includes(to);
}

export const targetsOf = (issue: Pick<BoardIssue, "state">): readonly (typeof BOARD_COLUMNS)[number][] => BOARD_COLUMNS.filter((column) => canMove(issue, column.id));

const byPosition = (a: BoardIssue, b: BoardIssue): number => a.position - b.position || a.number - b.number;

export function groupIssues(issues: readonly BoardIssue[], showSetAside = false): Record<BoardColumn, BoardIssue[]> {
  const groups: Record<BoardColumn, BoardIssue[]> = { open: [], in_progress: [], in_review: [], closed: [] };
  for (const issue of issues) {
    if (showSetAside || !isSetAside(issue)) {
      groups[columnOf(issue)].push(issue);
    }
  }
  for (const column of BOARD_COLUMNS) {
    groups[column.id].sort(byPosition);
  }
  return groups;
}

export const assigneeRef = (issue: Pick<BoardIssue, "assigneeKind" | "assigneeRef">): string | null =>
  issue.assigneeKind === null || issue.assigneeRef === null ? null : `${issue.assigneeKind}:${issue.assigneeRef}`;

export const assigneeLabel = (issue: Pick<BoardIssue, "assigneeKind" | "assigneeRef">): string => issue.assigneeRef ?? "";

export function parseAssignee(ref: string): { kind: "person" | "agent"; ref: string } | null {
  const at = ref.indexOf(":");
  const kind = ref.slice(0, at);
  return (kind === "person" || kind === "agent") && ref.length > at + 1 ? { kind, ref: ref.slice(at + 1) } : null;
}

export type BoardFilter = {
  readonly state?: IssueStateId | null;
  readonly assignee?: string | null;
  readonly query?: string;
  readonly categoryByLabel?: ReadonlyMap<string, string>;
  readonly categoryLabels?: ReadonlySet<string>;
};

const matchesQuery = (issue: BoardIssue, query: string, categoryByLabel?: ReadonlyMap<string, string>): boolean => {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const categories = issue.labels.map((label) => categoryByLabel?.get(label) ?? "");
  const haystack = `#${issue.number} ${issue.title} ${issue.labels.join(" ")} ${categories.join(" ")} ${assigneeLabel(issue)}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
};

export const filterIssues = (issues: readonly BoardIssue[], filter: BoardFilter): BoardIssue[] =>
  issues.filter((issue) =>
    (filter.state == null || issue.state === filter.state)
    && (filter.assignee == null || assigneeRef(issue) === filter.assignee)
    && (filter.categoryLabels === undefined || issue.labels.some((label) => filter.categoryLabels?.has(label)))
    && (filter.query === undefined || matchesQuery(issue, filter.query, filter.categoryByLabel)));

export function assigneesOf(issues: readonly BoardIssue[]): { ref: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const issue of issues) {
    const ref = assigneeRef(issue);
    if (ref !== null) {
      seen.set(ref, assigneeLabel(issue));
    }
  }
  return [...seen].map(([ref, label]) => ({ ref, label })).sort((a, b) => a.label.localeCompare(b.label));
}

export type TasksView = "list" | "board";
export const TASKS_VIEWS: readonly { readonly value: TasksView; readonly label: string }[] = [
  { value: "list", label: "List view" },
  { value: "board", label: "Board view" },
];
export const TASKS_VIEW_KEY = "agent-harness-app.tasks.view";

type ViewStore = Pick<Storage, "getItem" | "setItem">;
const browserStore = (): ViewStore | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export function readTasksView(store: ViewStore | null = browserStore()): TasksView {
  try {
    return store?.getItem(TASKS_VIEW_KEY) === "list" ? "list" : "board";
  } catch {
    return "board";
  }
}

export function writeTasksView(view: TasksView, store: ViewStore | null = browserStore()): void {
  try {
    store?.setItem(TASKS_VIEW_KEY, view);
  } catch {
  }
}

export const stateLabel = (issue: Pick<BoardIssue, "state">): string => BOARD_COLUMNS.find((column) => column.id === issue.state)?.label ?? issue.state;

export const LinkTarget = { Session: "session", Turn: "turn", Text: "text" } as const;
export type LinkTarget = (typeof LinkTarget)[keyof typeof LinkTarget];

export type LinkRow = { readonly key: string; readonly role: IssueLinkRole; readonly label: string; readonly agent: string | null; readonly sessionId: string | null; readonly turnId: string | null; readonly target: LinkTarget };

const LINK_AGENT_FALLBACK = "agent";
const ORIGIN_LABEL = "Created in turn";

export function workerOf(issue: Pick<BoardIssue, "links">): string | null {
  const newest = issue.links.filter((link) => link.role === IssueLinkRole.Worker).at(-1);
  return newest === undefined ? null : (newest.agentRef ?? LINK_AGENT_FALLBACK);
}

export function linkRowsOf(issue: Pick<BoardIssue, "links">, openable: (sessionId: string) => boolean): LinkRow[] {
  const rowOf = (link: BoardIssue["links"][number], at: number): LinkRow => {
    const agent = link.role === IssueLinkRole.Origin ? null : (link.agentRef ?? LINK_AGENT_FALLBACK);
    const label = link.role === IssueLinkRole.Origin ? ORIGIN_LABEL : `${link.role === IssueLinkRole.Worker ? "Worked" : "Reviewed"} by ${agent}`;
    const canOpen = link.sessionId !== "" && openable(link.sessionId);
    const turnId = link.role === IssueLinkRole.Origin && link.turnId !== "" ? link.turnId : null;
    const target = !canOpen ? LinkTarget.Text : turnId === null ? LinkTarget.Session : LinkTarget.Turn;
    return { key: `${link.role}:${at}`, role: link.role, label, agent, sessionId: canOpen ? link.sessionId : null, turnId: canOpen ? turnId : null, target };
  };
  const indexed = issue.links.map((link, at) => ({ link, at }));
  const of = (role: IssueLinkRole, newestFirst: boolean): LinkRow[] => {
    const rows = indexed.filter((one) => one.link.role === role).map((one) => rowOf(one.link, one.at));
    return newestFirst ? rows.reverse() : rows;
  };
  return [...of(IssueLinkRole.Origin, false), ...of(IssueLinkRole.Worker, true), ...of(IssueLinkRole.Reviewer, true)];
}
