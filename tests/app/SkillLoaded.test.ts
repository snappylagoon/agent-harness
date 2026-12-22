import { describe, expect, test } from "bun:test";

import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import type { FeedLine } from "@agent-harness/app/feed/Reducer";
import { isFamilyOff, loadedText, toolsLoadedText, toolsOffText, toolsUnavailableText, unavailableGroups, unresolvedText } from "@agent-harness/app/features/chat/SkillLoadedText";

const loaded = (fields: Record<string, unknown>): FeedLine => ({ v: 1, c: "commit", e: { kind: FeedKind.skillLoaded, seq: 1, turnId: "t1", ...fields } });
const checkLine = (fields: Record<string, unknown>): FeedLine => ({ v: 1, c: "observe", e: { kind: FeedKind.skillToolsChecked, seq: 2, turnId: "t1", ...fields } });
const text = (value: string): FeedLine => ({ v: 1, c: "commit", e: { kind: FeedKind.messageAppended, seq: 1, turnId: "t1", message: { role: "assistant", content: [{ kind: "text", text: value }] } } });
const loadsOf = (fields: Record<string, unknown>) => reduceFeed(emptyLiveTurn("hi", "t1"), loaded(fields)).parts.flatMap((part) => (part.kind === "skill" && part.load !== null ? [part.load] : []));

describe("the skill.loaded event in the live turn", () => {
  test.each([
    ["one loaded skill", { skills: [{ name: "a", size: 10 }], unresolved: [], tools: ["x"] }, [{ skills: [{ name: "a", size: 10 }], unresolved: [], tools: ["x"] }]],
    ["one unresolved name", { skills: [], unresolved: ["b"], tools: [] }, [{ skills: [], unresolved: ["b"], tools: [] }]],
    ["an empty event", { skills: [], unresolved: [], tools: [] }, []],
    ["a malformed event", { skills: [{ size: 3 }, "x", 4], unresolved: [1, null], tools: "x" }, []],
  ])("%s", (_name, fields, expected) => {
    expect(loadsOf(fields)).toEqual(expected);
  });
});

describe("the words of the rows", () => {
  test.each([
    [{ skills: [{ name: "a", size: 1229 }, { name: "b", size: 0 }], unresolved: [], tools: [] }, "Loaded skills a (1.2 KB), b"],
    [{ skills: [{ name: "a", size: 0 }], unresolved: [], tools: ["x", "y"] }, "Loaded skill a · tools added: x, y"],
    [{ skills: [], unresolved: ["z"], tools: [] }, null],
  ])("%o reads %s", (load, text) => {
    expect(loadedText(load)).toBe(text);
  });

  test("an unresolved name", () => {
    expect(unresolvedText("z")).toBe("Skill z was not found and was not loaded");
  });
});

describe("the skill.tools_checked event", () => {
  const checked = (fields: Record<string, unknown>) => reduceFeed(emptyLiveTurn("hi", "t1"), checkLine(fields)).parts.flatMap((part) => (part.kind === "skill" ? part.checks : []));

  test("the loaded tools and an unavailable one are kept, an empty event is not", () => {
    expect(checked({ skill: "a", loaded: ["x"], unavailable: [{ name: "y", why: "missing" }] })).toEqual([{ skill: "a", loaded: ["x"], unavailable: [{ name: "y", why: "missing" }] }]);
    expect(checked({ skill: "a", loaded: [], unavailable: [] })).toEqual([]);
  });

  test.each([
    ["denied", "Skill a: tool y is denied and was not loaded"],
    ["disabled", "Skill a: tool y is disabled and was not loaded"],
    ["missing", "Skill a: tool y is not offered in this session and was not loaded"],
    ["deferred_refused", "Skill a: tool y is refused by the tool catalog and was not loaded"],
  ] as const)("%s reads as a warning", (why, text) => {
    expect(toolsUnavailableText("a", { why, names: ["y"] })).toBe(text);
  });

  test("a whole tool family that is off reads as one line, and each reason gets its own", () => {
    const groups = unavailableGroups([{ name: "computer_apps", why: "missing" }, { name: "computer_click", why: "missing" }, { name: "x", why: "denied" }]);
    expect(groups.map((group) => toolsUnavailableText("computer-use", group))).toEqual([
      "Skill computer-use: 2 tools are not offered in this session and were not loaded: computer_apps, computer_click",
      "Skill computer-use: tool x is denied and was not loaded",
    ]);
  });

  test("the loaded tools read as one line", () => {
    expect(toolsLoadedText({ skill: "a", loaded: ["x", "y"], unavailable: [] })).toBe("Skill a: tools loaded: x, y");
  });
});

describe("a family of tools that is off", () => {
  test.each([
    ["every tool missing", [], [{ name: "a", why: "missing" }, { name: "b", why: "missing" }], true],
    ["a partial set missing", ["x"], [{ name: "a", why: "missing" }], false],
    ["one tool denied", [], [{ name: "a", why: "missing" }, { name: "b", why: "denied" }], false],
    ["nothing unavailable", ["x"], [], false],
  ] as const)("%s", (_name, loadedTools, unavailable, off) => {
    expect(isFamilyOff({ skill: "s", loaded: loadedTools, unavailable })).toBe(off);
  });

  test("the note is quiet and lists the tools", () => {
    expect(toolsOffText({ skill: "computer-use", loaded: [], unavailable: [{ name: "computer_apps", why: "missing" }, { name: "computer_click", why: "missing" }] })).toBe(
      "Skill computer-use needs tools this session does not offer: computer_apps, computer_click",
    );
  });
});

describe("the skill part in the turn", () => {
  test("it lands between the messages that surround it, with its check", () => {
    let seq = 0;
    const state = [text("before"), loaded({ skills: [{ name: "a", size: 1 }], unresolved: [], tools: [] }), checkLine({ skill: "a", loaded: [], unavailable: [{ name: "y", why: "missing" }] }), text("after")].reduce((turn, line) => reduceFeed(turn, { ...line, e: { ...line.e, seq: ++seq } }), emptyLiveTurn("hi", "t1"));
    expect(state.parts.map((part) => part.kind)).toEqual(["text", "skill", "text"]);
    const skill = state.parts[1]!;
    expect(skill.kind === "skill" && skill.checks.map((check) => check.skill)).toEqual(["a"]);
  });

  test("a check without a load right before it stands alone", () => {
    let seq = 0;
    const state = [text("before"), checkLine({ skill: "a", loaded: ["x"], unavailable: [] })].reduce((turn, line) => reduceFeed(turn, { ...line, e: { ...line.e, seq: ++seq } }), emptyLiveTurn("hi", "t1"));
    expect(state.parts.map((part) => part.kind)).toEqual(["text", "skill"]);
    expect(state.parts[1]).toEqual({ kind: "skill", status: "done", load: null, checks: [{ skill: "a", loaded: ["x"], unavailable: [] }] });
  });
});
