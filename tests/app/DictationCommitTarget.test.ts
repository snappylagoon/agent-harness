import { describe, expect, test } from "bun:test";

import { CommitOutcome, createCommitTarget, diffEdit } from "@agent-harness/app/features/dictation/CommitTarget";

describe("diffEdit", () => {
  test.each([
    ["same", "abc", "abc", null],
    ["insert", "ac", "abc", { start: 1, deleted: 0, inserted: 1 }],
    ["delete", "abc", "ac", { start: 1, deleted: 1, inserted: 0 }],
    ["replace", "abc", "aXYc", { start: 1, deleted: 1, inserted: 2 }],
    ["append", "ab", "abcd", { start: 2, deleted: 0, inserted: 2 }],
    ["clear", "abc", "", { start: 0, deleted: 3, inserted: 0 }],
    ["repeated letters", "aa", "aaa", { start: 2, deleted: 0, inserted: 1 }],
  ])("%s", (_n, before, after, edit) => {
    expect(diffEdit(before, after)).toEqual(edit);
  });
});

function box(initial: string, clipboard?: { writeText(text: string): Promise<void> }) {
  const state = { draft: initial, caret: -1 };
  const target = createCommitTarget({
    getDraft: () => state.draft,
    setDraft: (draft, caret) => Object.assign(state, { draft, caret }),
    ...(clipboard === undefined ? {} : { clipboard }),
  });
  const type = (draft: string) => {
    state.draft = draft;
    target.track(draft);
  };
  return { state, target, type };
}

describe("apply", () => {
  test("inserts at the caret of the start", async () => {
    const b = box("hello world");
    b.target.begin(5);
    expect(await b.target.apply("there", false)).toBe(CommitOutcome.Inserted);
    expect(b.state).toEqual({ draft: "hello there world", caret: 11 });
  });

  test("edits before the caret while recording shift the insert point", async () => {
    const b = box("world");
    b.target.begin(5);
    b.type("big world");
    expect(await b.target.apply("hello", false)).toBe(CommitOutcome.Inserted);
    expect(b.state.draft).toBe("big world hello");
  });

  test("a draft cleared while recording goes to the clipboard", async () => {
    const written: string[] = [];
    const b = box("some text", { writeText: async (t) => void written.push(t) });
    b.target.begin(9);
    b.type("");
    expect(await b.target.apply("hello", false)).toBe(CommitOutcome.Copied);
    expect(written).toEqual(["hello"]);
    expect(b.state.draft).toBe("");
  });

  test("another session goes to the clipboard, a refused copy says so", async () => {
    const b = box("x", { writeText: () => Promise.reject(new Error("denied")) });
    b.target.begin(1);
    expect(await b.target.apply("hello", true)).toBe(CommitOutcome.CopyFailed);
  });

  test("a live phrase goes in at the start caret, the next at the end of the span, and neither counts as an edit of the person", () => {
    const b = box("ab cd");
    b.target.begin(2);
    expect(b.target.insertLive("one", null, false)).toEqual({ start: 2, end: 6 });
    expect(b.state.draft).toBe("ab one cd");
    expect(b.target.insertLive("two", { start: 2, end: 6 }, false)).toEqual({ start: 6, end: 10 });
    expect(b.state.draft).toBe("ab one two cd");
    expect(b.target.track(b.state.draft)).toBeNull();
  });

  test("the edit of the person is returned by track", () => {
    const b = box("ab");
    b.target.begin(2);
    expect(b.target.track("abc")).toEqual({ start: 2, deleted: 0, inserted: 1 });
  });

  test.each([
    ["another session", "x", 1, null, true],
    ["a cleared draft, first phrase", "", 3, null, false],
    ["a cleared draft, later phrase", "", 0, { start: 0, end: 3 }, false],
  ])("a live phrase has no place: %s", (_n, draft, caret, at, sessionChanged) => {
    const b = box(draft);
    b.target.begin(caret);
    expect(b.target.insertLive("hi", at, sessionChanged)).toBeNull();
    expect(b.state.draft).toBe(draft);
  });

  test("empty text is nothing", async () => {
    const b = box("x");
    b.target.begin(1);
    expect(await b.target.apply("  ", false)).toBe(CommitOutcome.Nothing);
    expect(b.state.draft).toBe("x");
  });
});
