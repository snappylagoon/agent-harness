import { describe, expect, test } from "bun:test";

import { MAX_TITLE, isArchived, limitText, sessionTabTitle, titleProblem } from "@agent-harness/app/features/sessions/Edit";


describe("sessionTabTitle", () => {
  test.each([
    [{ title: "Check API", labels: { subagent_name: "QA-1" } }, "QA-1"],
    [{ title: "Check API", labels: { subagent_name: " " } }, "Check API"],
    [{ title: null }, "Untitled session"],
  ] as const)("shows %j as %s", (session, expected) => {
    expect(sessionTabTitle(session)).toBe(expected);
  });
});

describe("titleProblem", () => {
  test.each([
    ["Budget review", null],
    ["  padded  ", null],
    ["x".repeat(MAX_TITLE), null],
    ["", "Give the session a name."],
    ["   ", "Give the session a name."],
    ["x".repeat(MAX_TITLE + 1), `Use at most ${MAX_TITLE} characters.`],
  ])("%j gives %j", (text, problem) => {
    expect(titleProblem(text)).toBe(problem);
  });
});

describe("isArchived", () => {
  test.each([
    ["closed", true],
    ["active", false],
    ["suspended", false],
  ])("a %s session is archived: %p", (state, archived) => {
    expect(isArchived({ state })).toBe(archived);
  });
});

describe("limitText", () => {
  test.each([
    [12, "12"],
    ["0.5", "0.5"],
    [undefined, "No limit"],
    [null, "No limit"],
  ])("%p reads %s", (value, text) => {
    expect(limitText(value)).toBe(text);
  });
});
