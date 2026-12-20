import { newId } from "@agent-harness/core";
import type { IssueLinkRole } from "@agent-harness/core";
import type { Init } from "./Init";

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
