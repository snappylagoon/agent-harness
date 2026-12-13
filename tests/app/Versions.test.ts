import { describe, expect, test } from "bun:test";

import { cyclesOf } from "@agent-harness/app/features/chat/Versions";
import type { Cycle, VersionTimeline } from "@agent-harness/app/features/chat/Versions";

// The versions of a message, from the timelines of a session. Timelines come oldest first; a regenerate or edit of a turn holds the turns
// before it, then its own turn at the same position (docs/AGENT_SESSIONS.md). Each row: the timelines with their turns, the one shown,
// and for one turn the answer cycle and the user cycle ("index/count" with the timeline before and after, or null).

const root: VersionTimeline = { id: "root", parentTimelineId: null, branchReason: "root" };
const made = (id: string, parentTimelineId: string, branchReason: "regenerate" | "edit"): VersionTimeline => ({ id, parentTimelineId, branchReason });
const cycle = (index: number, count: number, previous: string | null, next: string | null): Cycle => ({ index, count, previous, next });

type Row = {
  readonly name: string;
  readonly timelines: readonly VersionTimeline[];
  readonly turns: Readonly<Record<string, readonly string[]>>;
  readonly shown: string;
  readonly turn: string;
  readonly answer: Cycle | null;
  readonly user: Cycle | null;
};

const rows: readonly Row[] = [
  { name: "the original alone has no cycle", timelines: [root], turns: { root: ["a"] }, shown: "root", turn: "a", answer: null, user: null },
  { name: "one regenerate: the original shows 1 of 2 on the answer", timelines: [root, made("r1", "root", "regenerate")], turns: { root: ["a"], r1: ["a1"] }, shown: "root", turn: "a", answer: cycle(1, 2, null, "r1"), user: null },
  { name: "one regenerate: the new answer shows 2 of 2", timelines: [root, made("r1", "root", "regenerate")], turns: { root: ["a"], r1: ["a1"] }, shown: "r1", turn: "a1", answer: cycle(2, 2, "root", null), user: null },
  {
    name: "two regenerates (the second of the first): 3 answers",
    timelines: [root, made("r1", "root", "regenerate"), made("r2", "r1", "regenerate")],
    turns: { root: ["a"], r1: ["a1"], r2: ["a2"] },
    shown: "r2",
    turn: "a2",
    answer: cycle(3, 3, "r1", null),
    user: null,
  },
  { name: "an edit is a user version, not an answer version", timelines: [root, made("e1", "root", "edit")], turns: { root: ["a"], e1: ["e"] }, shown: "root", turn: "a", answer: null, user: cycle(1, 2, null, "e1") },
  {
    name: "a regenerate of an edit cycles answers of the edit, and the user message still has two versions",
    timelines: [root, made("e1", "root", "edit"), made("g1", "e1", "regenerate")],
    turns: { root: ["a"], e1: ["e"], g1: ["g"] },
    shown: "g1",
    turn: "g",
    answer: cycle(2, 2, "e1", null),
    user: cycle(2, 2, "root", null),
  },
  {
    name: "from the original, the user cycle goes to the newest answer of the edit",
    timelines: [root, made("e1", "root", "edit"), made("g1", "e1", "regenerate")],
    turns: { root: ["a"], e1: ["e"], g1: ["g"] },
    shown: "root",
    turn: "a",
    answer: null,
    user: cycle(1, 2, null, "g1"),
  },
  {
    name: "a later turn is not a version of the earlier one",
    timelines: [root, made("r1", "root", "regenerate")],
    turns: { root: ["a", "b"], r1: ["a1"] },
    shown: "root",
    turn: "b",
    answer: null,
    user: null,
  },
  {
    name: "nested fork: a regenerate of the second turn cycles there, the first turn is shared",
    timelines: [root, made("r1", "root", "regenerate"), made("e1", "root", "edit")],
    turns: { root: ["a", "b"], r1: ["a", "b1"], e1: ["a2"] },
    shown: "r1",
    turn: "b1",
    answer: cycle(2, 2, "root", null),
    user: null,
  },
  {
    name: "nested fork: the shared first turn shows the edit on the user message only",
    timelines: [root, made("r1", "root", "regenerate"), made("e1", "root", "edit")],
    turns: { root: ["a", "b"], r1: ["a", "b1"], e1: ["a2"] },
    shown: "r1",
    turn: "a",
    answer: null,
    user: cycle(1, 2, null, "e1"),
  },
  {
    name: "a branch from a message is another session: its one timeline has no cycle",
    timelines: [root],
    turns: { root: ["a-copy", "b-copy"] },
    shown: "root",
    turn: "b-copy",
    answer: null,
    user: null,
  },
];

describe("cyclesOf", () => {
  test.each(rows)("$name", ({ timelines, turns, shown, turn, answer, user }) => {
    const found = cyclesOf(timelines, turns, shown)[turn];
    expect(found?.answer ?? null).toEqual(answer);
    expect(found?.user ?? null).toEqual(user);
  });
});
