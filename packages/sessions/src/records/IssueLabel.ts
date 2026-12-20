import type { Init } from "./Init";

export type IssueLabel = {
  issueId: string;
  label: string;
};

export function newIssueLabel(init: Init<IssueLabel, "issueId" | "label">): IssueLabel {
  return { ...init };
}
