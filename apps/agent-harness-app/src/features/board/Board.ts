import type { MethodResult } from "@agent-harness/client-sdk";
import { IssueLinkRole } from "@agent-harness/core/Issues";

// The pure part of the board (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.5 and W7): the four columns, which issue sits in which, where a card may
// move and how a drop is sent. The entity is an issue in code and on the wire; the screen says Tasks. No React here.

/** One issue as `issues.list` returns it. */
export type BoardIssue = MethodResult<"issues.list">["items"][number];
export type IssueStateId = BoardIssue["state"];
export type IssueCloseReasonId = NonNullable<BoardIssue["closeReason"]>;

// The wire values of the states and close reasons. The app does not import the core, so they are spelled once here;
// tests/app/BoardLogic.test.ts holds them equal to the core's `IssueState` and `IssueCloseReason`.
export const ISSUE_STATE = { Open: "open", InProgress: "in_progress", InReview: "in_review", Closed: "closed" } as const satisfies Record<string, IssueStateId>;
export const ISSUE_CLOSE_REASON = { Completed: "completed", NotPlanned: "not_planned", Duplicate: "duplicate" } as const satisfies Record<string, IssueCloseReasonId>;

// The error codes the board reacts to; the same code strings as the core's `AiErrorCode` rows (a test holds them equal).
export const ISSUE_ERROR = { Conflict: "issue_conflict", TransitionInvalid: "issue_transition_invalid" } as const;

/** The columns, left to right. The id is the wire state; `Done` is `closed` with the reason `completed`. */
export const BOARD_COLUMNS = [
  { id: ISSUE_STATE.Open, label: "Open" },
  { id: ISSUE_STATE.InProgress, label: "In progress" },
  { id: ISSUE_STATE.InReview, label: "In review" },
  { id: ISSUE_STATE.Closed, label: "Done" },
] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number]["id"];

/** What a drop on a column sends: Done is closed as completed. */
export type MoveTarget = { readonly state: IssueStateId; readonly closeReason?: IssueCloseReasonId };

/** The transition table; a copy of the core's `ISSUE_TRANSITIONS` (tests/app/BoardLogic.test.ts holds them equal). */
export const ISSUE_TRANSITIONS: Readonly<Record<IssueStateId, readonly IssueStateId[]>> = {
  [ISSUE_STATE.Open]: [ISSUE_STATE.InProgress, ISSUE_STATE.InReview, ISSUE_STATE.Closed],
  [ISSUE_STATE.InProgress]: [ISSUE_STATE.Open, ISSUE_STATE.InReview, ISSUE_STATE.Closed],
  [ISSUE_STATE.InReview]: [ISSUE_STATE.Open, ISSUE_STATE.InProgress, ISSUE_STATE.Closed],
  [ISSUE_STATE.Closed]: [ISSUE_STATE.Open, ISSUE_STATE.InProgress],
};

/** The board of a chat (its issues) or of a project (all of them). */
export type BoardScope = { readonly kind: "session"; readonly sessionId: string } | { readonly kind: "project"; readonly projectId: string };

/** The params of `issues.list` for a scope. */
export const scopeParams = (scope: BoardScope): { sessionId: string } | { projectId: string } =>
  scope.kind === "session" ? { sessionId: scope.sessionId } : { projectId: scope.projectId };

// The label key a delegate's session carries: the number of the issue it works on. Spelled once here; tests/app/BoardLogic.test.ts holds it equal to the host's `ISSUE_LABEL_KEY`.
export const ISSUE_LABEL_KEY = "issue";

/** The number of the issue a delegate works on, from its session labels; null when it has none (or the label is not a whole number). */
export function issueNumberOf(labels: Readonly<Record<string, string>> | null | undefined): number | null {
  const number = Number(labels?.[ISSUE_LABEL_KEY]);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/** The issue with `ownNumber` and every issue below it by `parentId`, at any depth; a cycle stops the walk, a missing number gives none. */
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

/** What a delegate's Tasks view can show: its own task and the ones below it, or the whole chat's board. */
export const DELEGATE_TASKS = { Own: "own", Whole: "whole" } as const;
export type DelegateTasksChoice = (typeof DELEGATE_TASKS)[keyof typeof DELEGATE_TASKS];

/** The scope of a Tasks view: every task (a root chat or the project), a delegate's subtree, or the whole chat read-only (`switchable` when the delegate has an issue to go back to). */
export type TasksScope =
  | { readonly kind: "all" }
  | { readonly kind: typeof DELEGATE_TASKS.Own; readonly ownNumber: number }
  | { readonly kind: typeof DELEGATE_TASKS.Whole; readonly switchable: boolean };

/** The one decision: a session without a parent sees everything; a delegate sees its subtree by default and the whole chat read-only on request or when it has no issue label. */
export function tasksScopeOf(isDelegate: boolean, ownNumber: number | null, choice: DelegateTasksChoice): TasksScope {
  if (!isDelegate) {
    return { kind: "all" };
  }
  return ownNumber !== null && choice === DELEGATE_TASKS.Own ? { kind: DELEGATE_TASKS.Own, ownNumber } : { kind: DELEGATE_TASKS.Whole, switchable: ownNumber !== null };
}

/** The column an issue is shown in: its state. */
export const columnOf = (issue: Pick<BoardIssue, "state">): BoardColumn => issue.state;

/** A closed issue that was not done (not planned, a duplicate): hidden unless the board says to show it. */
export const isSetAside = (issue: Pick<BoardIssue, "state" | "closeReason">): boolean =>
  issue.state === ISSUE_STATE.Closed && issue.closeReason !== ISSUE_CLOSE_REASON.Completed;

/** The state and reason a card moved to a column gets. */
export const moveTarget = (column: BoardColumn): MoveTarget =>
  column === ISSUE_STATE.Closed ? { state: ISSUE_STATE.Closed, closeReason: ISSUE_CLOSE_REASON.Completed } : { state: column };

/** Whether a card may move to a column: the table allows it,. */
export function canMove(issue: Pick<BoardIssue, "state">, to: BoardColumn): boolean {
  return ISSUE_TRANSITIONS[issue.state].includes(to);
}

/** The columns a card can move to, in column order. */
export const targetsOf = (issue: Pick<BoardIssue, "state">): readonly (typeof BOARD_COLUMNS)[number][] => BOARD_COLUMNS.filter((column) => canMove(issue, column.id));

const byPosition = (a: BoardIssue, b: BoardIssue): number => a.position - b.position || a.number - b.number;

/** The issues of each column, by position then number. Issues set aside (closed, not completed) are left out unless `showSetAside`. */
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

/** `person:<id>` or `agent:<name>`, or null when nobody is assigned. */
export const assigneeRef = (issue: Pick<BoardIssue, "assigneeKind" | "assigneeRef">): string | null =>
  issue.assigneeKind === null || issue.assigneeRef === null ? null : `${issue.assigneeKind}:${issue.assigneeRef}`;

/** What a card shows as the assignee: the agent's name or the person's id; empty when nobody. */
export const assigneeLabel = (issue: Pick<BoardIssue, "assigneeKind" | "assigneeRef">): string => issue.assigneeRef ?? "";

/** The assignee of a `kind:ref` string as `issues.create` and `issues.update` take it. */
export function parseAssignee(ref: string): { kind: "person" | "agent"; ref: string } | null {
  const at = ref.indexOf(":");
  const kind = ref.slice(0, at);
  return (kind === "person" || kind === "agent") && ref.length > at + 1 ? { kind, ref: ref.slice(at + 1) } : null;
}

export type BoardFilter = { readonly state?: IssueStateId | null; readonly assignee?: string | null; /** Words that must all appear in the number, title, labels or assignee (case does not matter). */ readonly query?: string };

/** Does the issue fit what was typed? Every word must appear in "#number title labels assignee". */
const matchesQuery = (issue: BoardIssue, query: string): boolean => {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const haystack = `#${issue.number} ${issue.title} ${issue.labels.join(" ")} ${assigneeLabel(issue)}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
};

/** The issues that match the filter (a missing or null part matches all); an assignee is a `assigneeRef` string. */
export const filterIssues = (issues: readonly BoardIssue[], filter: BoardFilter): BoardIssue[] =>
  issues.filter((issue) => (filter.state == null || issue.state === filter.state) && (filter.assignee == null || assigneeRef(issue) === filter.assignee) && (filter.query === undefined || matchesQuery(issue, filter.query)));

/** The distinct assignees on a board, as `{ ref, label }`, by label. */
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

/** The two views of the Tasks screen: the rows (`list`) or the four columns (`board`, the default). */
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

/** The view chosen last time; `board` when none or when the storage is missing or blocked. */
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
    // not stored
  }
}

/** The label of the column an issue sits in (Done for any closed one). */
export const stateLabel = (issue: Pick<BoardIssue, "state">): string => BOARD_COLUMNS.find((column) => column.id === issue.state)?.label ?? issue.state;

/** What a row of the dialog's Links section does: open the chat at a turn, open a session, or only say it (no button). */
export const LinkTarget = { Session: "session", Turn: "turn", Text: "text" } as const;
export type LinkTarget = (typeof LinkTarget)[keyof typeof LinkTarget];

export type LinkRow = { readonly key: string; readonly role: IssueLinkRole; readonly label: string; readonly agent: string | null; readonly sessionId: string | null; readonly turnId: string | null; readonly target: LinkTarget };

const LINK_AGENT_FALLBACK = "agent";
const ORIGIN_LABEL = "Created in turn";

/** The agent name of the newest worker link; null when the task has no worker (the card then shows nothing). */
export function workerOf(issue: Pick<BoardIssue, "links">): string | null {
  const newest = issue.links.filter((link) => link.role === IssueLinkRole.Worker).at(-1);
  return newest === undefined ? null : (newest.agentRef ?? LINK_AGENT_FALLBACK);
}

/**
 * The rows of the Links section: the origin, then the workers, then the reviewers (the workers and reviewers newest first; links arrive oldest first).
 * A link with no session, or one the viewer cannot open (`openable` says no), is plain text. No links give no rows.
 */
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
