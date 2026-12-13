import type { IssueActorKind, IssueState } from "@agent-harness/core";
import type { Issue, IssueEvent, IssueLabel } from "../records";

/** What a listing keeps; every field is optional and they combine with and. `assignee` matches kind and ref. */
export type IssueFilter = {
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly state?: IssueState;
  readonly assignee?: { readonly kind: IssueActorKind; readonly ref: string };
  readonly label?: string;
  readonly limit?: number;
  readonly offset?: number;
};

/**
 * `IIssueRepository`: issues, their labels and their append-only log (`records/Issue.ts`). Unique: `(tenant, projectId, number)`.
 */
export interface IIssueRepository {
  /** Insert the issue with the next number of its project (set on the record); the unit of work is what makes the allocation safe. */
  create(issue: Issue): Promise<void>;
  get(tenant: string, id: string): Promise<Issue | null>;
  getByNumber(tenant: string, projectId: string, number: number): Promise<Issue | null>;
  /** The tenant's issues that match, by `position` then `number`; `limit` and `offset` page the result. */
  list(tenant: string, filter: IssueFilter): Promise<readonly Issue[]>;
  /** Write the issue when its stored `updatedAt` is still `expectedUpdatedAt`; false (nothing written) on a stale write. */
  update(issue: Issue, expectedUpdatedAt: Date): Promise<boolean>;
  /** Replace the labels of the issue. */
  setLabels(issueId: string, labels: readonly string[]): Promise<void>;
  /** The labels of the issue, sorted. */
  listLabels(issueId: string): Promise<readonly string[]>;
  /** The labels of several issues at once, as rows. */
  listLabelsOf(issueIds: readonly string[]): Promise<readonly IssueLabel[]>;
  /** Append to the log; the repository sets `seq` on the event. There is no update and no delete. */
  appendEvent(event: IssueEvent): Promise<void>;
  /** The log of the issue, oldest first. */
  listEvents(issueId: string): Promise<readonly IssueEvent[]>;
  /** Remove every issue of the project, with their labels and log (the project is going). */
  removeByProject(tenant: string, projectId: string): Promise<void>;
}
