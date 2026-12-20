import type { IssueActorKind, IssueState } from "@agent-harness/core";
import type { Issue, IssueEvent, IssueLabel, IssueLink } from "../records";

export type IssueFilter = {
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly state?: IssueState;
  readonly assignee?: { readonly kind: IssueActorKind; readonly ref: string };
  readonly label?: string;
  readonly limit?: number;
  readonly offset?: number;
};

export interface IIssueRepository {
  create(issue: Issue): Promise<void>;
  get(tenant: string, id: string): Promise<Issue | null>;
  getByNumber(tenant: string, projectId: string, number: number): Promise<Issue | null>;
  list(tenant: string, filter: IssueFilter): Promise<readonly Issue[]>;
  update(issue: Issue, expectedUpdatedAt: Date): Promise<boolean>;
  setLabels(issueId: string, labels: readonly string[]): Promise<void>;
  listLabels(issueId: string): Promise<readonly string[]>;
  listLabelsOf(issueIds: readonly string[]): Promise<readonly IssueLabel[]>;
  addLink(link: IssueLink): Promise<boolean>;
  listLinks(issueId: string): Promise<readonly IssueLink[]>;
  listLinksOf(issueIds: readonly string[]): Promise<readonly IssueLink[]>;
  appendEvent(event: IssueEvent): Promise<void>;
  listEvents(issueId: string): Promise<readonly IssueEvent[]>;
  removeByProject(tenant: string, projectId: string): Promise<void>;
}
