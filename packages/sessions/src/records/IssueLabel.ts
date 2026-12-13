import type { Init } from "./Init";

/** A label on an issue (`issue_labels`): one row per issue and label. */
export type IssueLabel = {
  issueId: string;
  label: string;
};

export function newIssueLabel(init: Init<IssueLabel, "issueId" | "label">): IssueLabel {
  return { ...init };
}
