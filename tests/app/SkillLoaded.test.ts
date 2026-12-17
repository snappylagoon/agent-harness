import { describe, expect, test } from "bun:test";

import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import type { FeedLine } from "@agent-harness/app/feed/Reducer";
import { loadedText, unresolvedText } from "@agent-harness/app/features/chat/SkillLoadedText";

const loaded = (fields: Record<string, unknown>): FeedLine => ({ v: 1, c: "commit", e: { kind: FeedKind.skillLoaded, seq: 1, turnId: "t1", ...fields } });
const loadsOf = (fields: Record<string, unknown>) => reduceFeed(emptyLiveTurn("hi", "t1"), loaded(fields)).skillLoads;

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
