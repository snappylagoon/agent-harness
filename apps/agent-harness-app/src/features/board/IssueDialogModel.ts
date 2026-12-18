import type { BoardIssue, LinkRow } from "./Board";

// The pure part of the task dialog: what the sidebar shows and the one editing state. A field the issue model does not have (priority, milestone, type, estimate)
// is not here and is not drawn. No React here.

/** The dialog's editing phase: reading, or editing the title and the description (the pencil starts it; Save and Cancel end it). */
export const IssueMode = { View: "view", Edit: "edit" } as const;
export type IssueMode = (typeof IssueMode)[keyof typeof IssueMode];
export type IssueModeEvent = "edit" | "cancel" | "saved";

/** The transition table: `edit` only from View; `cancel` and `saved` only from Edit; any other event keeps the phase (a stale event). */
export const nextMode = (mode: IssueMode, event: IssueModeEvent): IssueMode =>
  event === "edit" ? IssueMode.Edit : mode === IssueMode.Edit && (event === "cancel" || event === "saved") ? IssueMode.View : mode;

/** One person or agent, as `kind:ref`. */
export type Participant = { readonly kind: string; readonly ref: string };

/** The people and agents that touched the task, once each, in order of first appearance: the creator, the assignee, the workers and reviewers, then the actors of the log. */
export function participantsOf(issue: Pick<BoardIssue, "createdByKind" | "createdByRef" | "assigneeKind" | "assigneeRef" | "links">, events: readonly { actorKind: string; actorRef: string }[] = []): Participant[] {
  const all: Participant[] = [{ kind: issue.createdByKind, ref: issue.createdByRef }];
  if (issue.assigneeKind !== null && issue.assigneeRef !== null) {
    all.push({ kind: issue.assigneeKind, ref: issue.assigneeRef });
  }
  for (const link of issue.links) {
    if (link.agentRef !== null && link.agentRef !== "") {
      all.push({ kind: "agent", ref: link.agentRef });
    }
  }
  for (const event of events) {
    all.push({ kind: event.actorKind, ref: event.actorRef });
  }
  const seen = new Set<string>();
  return all.filter((one) => one.ref !== "" && !seen.has(`${one.kind}:${one.ref}`) && seen.add(`${one.kind}:${one.ref}`));
}

/** The assignee as a list (one at most today). */
export const assigneeListOf = (issue: Pick<BoardIssue, "assigneeKind" | "assigneeRef">): Participant[] =>
  issue.assigneeKind === null || issue.assigneeRef === null ? [] : [{ kind: issue.assigneeKind, ref: issue.assigneeRef }];

/** The chips of the header, only for what exists: the parent task, the outside link and where the task was created. */
export type HeaderChip = { readonly id: "parent" | "link" | "origin"; readonly label: string };
export function headerChipsOf(issue: Pick<BoardIssue, "parentId" | "externalRef">, rows: readonly Pick<LinkRow, "role">[]): HeaderChip[] {
  const chips: HeaderChip[] = [];
  if (issue.parentId !== null) {
    chips.push({ id: "parent", label: "Sub-task" });
  }
  if (issue.externalRef !== null && issue.externalRef !== "") {
    chips.push({ id: "link", label: issue.externalRef });
  }
  if (rows.some((row) => row.role === "origin")) {
    chips.push({ id: "origin", label: "From a chat turn" });
  }
  return chips;
}

/** One letter for an avatar. */
export const initialOf = (ref: string): string => ref.trim().slice(0, 1).toUpperCase() || "?";
