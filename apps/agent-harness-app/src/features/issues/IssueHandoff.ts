import type { GitIssueDetail } from "../../client/Issues";
import { issueLinkToken } from "../editor/ReferenceTokens";
import { HandoffJoin, handOffToChat } from "../git/PrHandoff";

/** The longest body copied into a draft; a longer one is cut and says so. */
export const ISSUE_BODY_LIMIT = 4000;
/** The longest suggested workspace name. */
export const WORKSPACE_NAME_LIMIT = 50;

export type IssueScope = { readonly projectId: string; readonly sessionId?: string | undefined };

/** A git-safe name from the key and the title of an issue: `#41` and "Fix login" give `issue-41-fix-login`. The key comes from the ref, so no provider is tested. */
export function suggestWorkspaceName(issue: Pick<GitIssueDetail, "ref" | "title">): string {
  const slug = (text: string): string => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const key = slug(issue.ref.key);
  const head = key === "" ? "issue" : `issue-${key}`;
  const title = slug(issue.title);
  return `${head}${title === "" ? "" : `-${title}`}`.slice(0, WORKSPACE_NAME_LIMIT).replace(/-+$/, "");
}

/** The text of a new session draft for an issue: title, link, key and body as context, and the suggested worktree and branch name. Nothing here is a system prompt. */
export function issueHandoffText(issue: GitIssueDetail): string {
  const body = issue.body.trim();
  const shown = body.length > ISSUE_BODY_LIMIT ? `${body.slice(0, ISSUE_BODY_LIMIT)}\n\n[The description was cut after ${ISSUE_BODY_LIMIT} characters. Read the full text at ${issue.url}]` : body;
  return [
    `Work on issue ${issue.ref.key}: ${issue.title}`,
    issue.url,
    `Suggested worktree and branch: ${suggestWorkspaceName(issue)}`,
    shown === "" ? "The issue has no description." : `Description:\n\n${shown}`,
  ].join("\n\n");
}

/** Open the new session draft of the project with the issue as its text. A person reads it and sends it. */
export const startSessionFromIssue = (issue: GitIssueDetail, scope: Pick<IssueScope, "projectId">): void => handOffToChat(issueHandoffText(issue), { projectId: scope.projectId });

/** Add an `issue:` reference pill to the focused session draft, else to the new session draft of the project. */
export const referenceIssueInChat = (issue: GitIssueDetail, scope: IssueScope): void =>
  handOffToChat(`${issueLinkToken(issue.ref.key, `${issue.ref.key} ${issue.title}`)} `, scope, { join: HandoffJoin.Space });
