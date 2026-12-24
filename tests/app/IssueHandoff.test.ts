import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ProviderId } from "@agent-harness/core/Projects";
import type { GitIssueDetail } from "@agent-harness/app/client/Issues";
import { ISSUE_BODY_LIMIT, issueHandoffText, referenceIssueInChat, startSessionFromIssue, suggestWorkspaceName } from "@agent-harness/app/features/issues/IssueHandoff";
import { boxKey, readBox, resetBoxes } from "@agent-harness/app/modules/ComposerApi";
import { releaseDom } from "./Dom";

releaseDom();

const issue = (over: Partial<GitIssueDetail> = {}): GitIssueDetail => ({
  ref: { provider: ProviderId.Github, id: "41", key: "#41" }, title: "Fix login", url: "https://github.example/demo/app/issues/41", state: "open", author: "ana",
  assignees: [], labels: [], commentCount: 0, updatedAt: "2026-11-20T09:00:00Z", body: "Login fails on Safari.", ...over,
} as GitIssueDetail);

beforeEach(() => { window.location.hash = "#/chats"; resetBoxes(); });
afterEach(() => resetBoxes());

describe("suggestWorkspaceName", () => {
  const long = "a very long title that goes on and on and on and on and on";
  test.each([
    ["#41", "Fix login", "issue-41-fix-login"],
    ["#7", "Ünïcode: Fix `the` bug!!", "issue-7-unicode-fix-the-bug"],
    ["#7", "!!!", "issue-7"],
    ["ENG-12", "Crash", "issue-eng-12-crash"],
  ])("%s %s gives %s", (key, title, expected) => {
    expect(suggestWorkspaceName(issue({ ref: { provider: ProviderId.Github, id: "1", key }, title }))).toBe(expected);
  });
  test("a long title is cut with no trailing dash", () => {
    const name = suggestWorkspaceName(issue({ title: long }));
    expect(name.length).toBeLessThanOrEqual(50);
    expect(name).toMatch(/^issue-41-a-very-long[a-z0-9-]*[a-z0-9]$/);
  });
});

describe("issueHandoffText", () => {
  test("holds the title, the link, the key, the suggested name and the body", () => {
    const text = issueHandoffText(issue());
    for (const part of ["#41", "Fix login", "https://github.example/demo/app/issues/41", "issue-41-fix-login", "Login fails on Safari."]) expect(text).toContain(part);
  });
  test("a very long body is cut with a visible note", () => {
    const text = issueHandoffText(issue({ body: "x".repeat(ISSUE_BODY_LIMIT + 500) }));
    expect(text).toContain(`cut after ${ISSUE_BODY_LIMIT} characters`);
    expect(text).not.toContain("x".repeat(ISSUE_BODY_LIMIT + 1));
  });
  test("an empty body is said", () => {
    expect(issueHandoffText(issue({ body: "  " }))).toContain("no description");
  });
});

describe("the handoff to the chat draft", () => {
  test("Start session writes the new session draft and opens it", () => {
    startSessionFromIssue(issue(), { projectId: "p1" });
    expect(readBox(boxKey(undefined)).draft).toContain("Fix login");
    expect(window.location.hash).toContain("p1");
  });
  test("Reference adds a pill and a space to the focused session draft, after the text already there", () => {
    referenceIssueInChat(issue(), { projectId: "p1", sessionId: "s1" });
    expect(readBox(boxKey("s1")).draft).toBe("[#41 Fix login](issue:#41) ");
    referenceIssueInChat(issue({ ref: { provider: ProviderId.Github, id: "2", key: "#2" }, title: "Other" }), { projectId: "p1", sessionId: "s1" });
    expect(readBox(boxKey("s1")).draft).toBe("[#41 Fix login](issue:#41) [#2 Other](issue:#2) ");
  });
  test("Reference without a session goes to the new session draft of the project", () => {
    referenceIssueInChat(issue(), { projectId: "p1" });
    expect(readBox(boxKey(undefined)).draft).toContain("](issue:");
    expect(window.location.hash).toContain("p1");
  });
});
