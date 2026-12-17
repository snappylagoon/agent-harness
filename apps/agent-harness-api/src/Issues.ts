import { IssueActorKind } from "@agent-harness/core";
import type { Issue, IssueLink } from "@agent-harness/sessions";
import { WireErrorCode } from "@agent-harness/protocol";

import { ApiError } from "./Errors";

/** A link on the wire: the record without its own id and its issue. */
export type IssueLinkView = Pick<IssueLink, "role" | "sessionId" | "turnId" | "jobId" | "agentRef" | "createdAt">;

/** The wire's issue view holds its labels and links; the host returns them beside the record. */
export function issueView(view: { readonly issue: Issue; readonly labels: readonly string[]; readonly links: readonly IssueLink[] }): Issue & { readonly labels: readonly string[]; readonly links: readonly IssueLinkView[] } {
  return { ...view.issue, labels: view.labels, links: view.links.map(({ role, sessionId, turnId, jobId, agentRef, createdAt }) => ({ role, sessionId, turnId, jobId, agentRef, createdAt })) };
}

/** `issues.list`'s cursor is the offset the next page starts at (the service pages by `limit` and `offset`). */
export function offsetOf(cursor: unknown): number {
  if (cursor === undefined) {
    return 0;
  }
  const offset = Number(cursor);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new ApiError(WireErrorCode.InvalidCursor, "the cursor is one a page of this list gave", { cursor });
  }
  return offset;
}

/** The `assignee` filter: `person:<id>` or `agent:<name>`. */
export function assigneeFilterOf(value: unknown): { readonly kind: IssueActorKind; readonly ref: string } | undefined {
  if (value === undefined) {
    return undefined;
  }
  const text = String(value);
  const cut = text.indexOf(":");
  const kind = text.slice(0, cut);
  const ref = text.slice(cut + 1);
  if (cut < 1 || ref === "" || !Object.values(IssueActorKind).includes(kind as IssueActorKind)) {
    throw new ApiError(WireErrorCode.InvalidParams, "an assignee is `person:<id>` or `agent:<name>`", { assignee: value });
  }
  return { kind: kind as IssueActorKind, ref };
}

/** One page of a board: a full page may have a next one (its cursor is the offset after it); a short one is the last. */
export function issuePage<T>(rows: readonly T[], limit: number, offset: number): { readonly items: readonly T[]; readonly nextCursor: string | null } {
  return { items: rows, nextCursor: rows.length >= limit ? String(offset + rows.length) : null };
}
