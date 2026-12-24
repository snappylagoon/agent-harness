import { describe, expect, test } from "bun:test";

import { ProviderId } from "@agent-harness/core";
import { renderIssueSearch } from "@agent-harness/plugin-projects/IssueSearchQuery";
import { IssueSort, IssueState } from "@agent-harness/plugin-projects/ProviderTypes";
import type { IssueQuery } from "@agent-harness/plugin-projects/ProviderTypes";

const SOURCE = { provider: ProviderId.Github, host: "github.com", project: "acme/app" };
const BASE = "repo:acme/app is:issue";

const ROWS: readonly (readonly [string, Partial<IssueQuery>, string])[] = [
  ["default is open, updated first", {}, `${BASE} is:open sort:updated-desc`],
  ["closed state", { state: IssueState.Closed }, `${BASE} is:closed sort:updated-desc`],
  ["all states add nothing", { state: IssueState.All }, `${BASE} sort:updated-desc`],
  ["assignee", { assignee: "bo" }, `${BASE} is:open assignee:bo sort:updated-desc`],
  ["author", { author: "ana" }, `${BASE} is:open author:ana sort:updated-desc`],
  ["one label per entry", { labels: ["bug", "p1"] }, `${BASE} is:open label:bug label:p1 sort:updated-desc`],
  ["label with a space is quoted", { labels: ["good first issue"] }, `${BASE} is:open label:"good first issue" sort:updated-desc`],
  ["label quote is escaped", { labels: ['say "hi"'] }, `${BASE} is:open label:"say \\"hi\\"" sort:updated-desc`],
  ["created sort", { sort: IssueSort.Created }, `${BASE} is:open sort:created-desc`],
  ["comments sort", { sort: IssueSort.Comments }, `${BASE} is:open sort:comments-desc`],
  ["free text comes last", { text: "crash on start", sort: IssueSort.Created }, `${BASE} is:open sort:created-desc crash on start`],
  ["empty text adds nothing", { text: "   " }, `${BASE} is:open sort:updated-desc`],
];

describe("renderIssueSearch", () => {
  test.each(ROWS)("%s", (_name, query, expected) => {
    expect(renderIssueSearch(SOURCE, { limit: 10, ...query })).toBe(expected);
  });
});
