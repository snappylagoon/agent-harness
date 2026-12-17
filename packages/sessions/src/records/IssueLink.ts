import { newId } from "@agent-harness/core";
import type { IssueLinkRole } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * A link from an issue to a turn (`issue_links`): the turn that created it (`origin`), the sub-agent turn and job that picked it up
 * (`worker`), the reviewer (`reviewer`). Unique on `(issueId, role, sessionId, turnId)`, so a duplicate delivery writes nothing.
 */
export type IssueLink = {
  id: string;
  issueId: string;
  role: IssueLinkRole;
  sessionId: string;
  turnId: string;
  jobId: string | null;
  agentRef: string | null;
  createdAt: Date;
};

export function newIssueLink(init: Init<IssueLink, "issueId" | "role" | "sessionId" | "turnId">): IssueLink {
  return { id: newId(), jobId: null, agentRef: null, createdAt: new Date(), ...init };
}
