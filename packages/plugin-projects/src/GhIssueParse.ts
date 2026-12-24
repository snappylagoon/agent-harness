import { ProviderId } from "@agent-harness/core";

import { ForgeError, ForgeErrorCode } from "./ForgeAdapter";
import { bad, isBotAuthor, isObject, objects, optStr, parseJson, str } from "./GhForgeParse";
import { IssueState } from "./ProviderTypes";
import type { CommentPage, IssueComment, IssueDetail, IssuePage, IssueSummary } from "./ProviderTypes";

type Json = Record<string, unknown>;

/** The fields every issue query selects. The tracker and the recorded fixtures share this shape. */
export const ISSUE_FIELDS = "id number title url state createdAt updatedAt closedAt author{login} assignees(first:10){nodes{login}} labels(first:30){nodes{name}} comments{totalCount} milestone{title}";
export const COMMENT_FIELDS = "id body createdAt updatedAt url author{login avatarUrl __typename}";

const child = (raw: unknown, key: string): Json | null => (isObject(raw) && isObject(raw[key]) ? raw[key] : null);
const nodesOf = (raw: Json, key: string): Json[] => objects(child(raw, key)?.["nodes"]);

function pageInfo(raw: Json | null, what: string): string | undefined {
  const info = child(raw, "pageInfo");
  if (info === null) throw bad(what);
  return info["hasNextPage"] === true ? optStr(info["endCursor"]) : undefined;
}

function parseSummary(raw: Json): IssueSummary {
  const number = raw["number"];
  if (typeof number !== "number") throw bad("issue");
  const author = str(child(raw, "author")?.["login"]);
  const state = str(raw["state"]).toLowerCase() === IssueState.Closed ? IssueState.Closed : IssueState.Open;
  const totalCount = child(raw, "comments")?.["totalCount"];
  return {
    ref: { provider: ProviderId.Github, id: str(raw["id"]), key: `#${String(number)}` },
    title: str(raw["title"]),
    url: str(raw["url"]),
    state,
    author: author === "" ? "ghost" : author,
    assignees: nodesOf(raw, "assignees").map((n) => str(n["login"])).filter((n) => n !== ""),
    labels: nodesOf(raw, "labels").map((n) => str(n["name"])).filter((n) => n !== ""),
    commentCount: typeof totalCount === "number" ? totalCount : 0,
    updatedAt: str(raw["updatedAt"]),
  };
}

function parseDetailNode(raw: Json): IssueDetail {
  const milestone = optStr(child(raw, "milestone")?.["title"]);
  const closedAt = optStr(raw["closedAt"]);
  return { ...parseSummary(raw), body: str(raw["body"]), createdAt: str(raw["createdAt"]), ...(milestone === undefined ? {} : { milestone }), ...(closedAt === undefined ? {} : { closedAt }) };
}

function parseComment(raw: Json): IssueComment {
  const author = child(raw, "author");
  const login = str(author?.["login"]);
  const avatarUrl = optStr(author?.["avatarUrl"]);
  const url = optStr(raw["url"]);
  const updatedAt = optStr(raw["updatedAt"]);
  return {
    id: str(raw["id"]),
    author: login === "" ? "ghost" : login,
    body: str(raw["body"]),
    createdAt: str(raw["createdAt"]),
    isBot: isBotAuthor(author),
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
    ...(url === undefined ? {} : { url }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

const dataOf = (text: string, what: string): Json => {
  const root = parseJson(text, what);
  const data = child(root, "data");
  if (data === null) throw bad(what);
  return data;
};

/** `data.search {issueCount, pageInfo, nodes}` of the list query. */
export function parseIssueSearch(text: string): IssuePage {
  const search = child(dataOf(text, "issue search"), "search");
  if (search === null || !Array.isArray(search["nodes"])) throw bad("issue search");
  const nextCursor = pageInfo(search, "issue search");
  const total = typeof search["issueCount"] === "number" ? search["issueCount"] : undefined;
  const items = objects(search["nodes"]).filter((node) => typeof node["number"] === "number").map(parseSummary);
  return { items, ...(nextCursor === undefined ? {} : { nextCursor }), ...(total === undefined ? {} : { total }) };
}

/** `data.repository.issue` (or `data.node`) of the detail query. */
export function parseIssueDetail(text: string): IssueDetail {
  const data = dataOf(text, "issue");
  const issue = child(child(data, "repository"), "issue") ?? child(data, "node");
  if (issue === null) throw new ForgeError(ForgeErrorCode.NotFound, "issue not found");
  return parseDetailNode(issue);
}

/** `issue.comments {pageInfo, nodes}` of the comments query. */
export function parseIssueComments(text: string): CommentPage {
  const data = dataOf(text, "issue comments");
  const issue = child(child(data, "repository"), "issue") ?? child(data, "node");
  if (issue === null) throw new ForgeError(ForgeErrorCode.NotFound, "issue not found");
  const comments = child(issue, "comments");
  if (comments === null || !Array.isArray(comments["nodes"])) throw bad("issue comments");
  const nextCursor = pageInfo(comments, "issue comments");
  return { items: objects(comments["nodes"]).map(parseComment), ...(nextCursor === undefined ? {} : { nextCursor }) };
}
