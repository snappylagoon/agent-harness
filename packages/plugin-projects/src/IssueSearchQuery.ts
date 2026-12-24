import { IssueSort, IssueState } from "./ProviderTypes";
import type { IssueQuery, TrackerSource } from "./ProviderTypes";

const SORT_QUALIFIER: Readonly<Record<IssueSort, string>> = {
  [IssueSort.Updated]: "sort:updated-desc",
  [IssueSort.Created]: "sort:created-desc",
  [IssueSort.Comments]: "sort:comments-desc",
};

/** A qualifier value: bare when it has no space or quote, else double-quoted with `\` and `"` escaped. */
const qualifierValue = (value: string): string => (/[\s"\\]/.test(value) ? `"${value.replace(/[\\"]/g, "\\$&")}"` : value);

/** Renders an IssueQuery as GitHub search text. Pure: the same input always gives the same text. */
export function renderIssueSearch(source: TrackerSource, query: IssueQuery): string {
  const parts = [`repo:${source.project}`, "is:issue"];
  if (query.state !== IssueState.All) parts.push(query.state === IssueState.Closed ? "is:closed" : "is:open");
  if (query.assignee !== undefined && query.assignee !== "") parts.push(`assignee:${qualifierValue(query.assignee)}`);
  if (query.author !== undefined && query.author !== "") parts.push(`author:${qualifierValue(query.author)}`);
  for (const label of query.labels ?? []) if (label !== "") parts.push(`label:${qualifierValue(label)}`);
  parts.push(SORT_QUALIFIER[query.sort ?? IssueSort.Updated]);
  const text = query.text?.trim() ?? "";
  if (text !== "") parts.push(text);
  return parts.join(" ");
}
