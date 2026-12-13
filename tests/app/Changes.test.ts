import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import { UNDO_LIST_CAP, chipText, conflictMessage, countsText, hunkRows, offMessage, statusLabel, undoConfirmText, undoFiles } from "@agent-harness/app/features/changes/Changes";
import type { ChangedFile, TurnChanges } from "@agent-harness/app/features/changes/Changes";

// The pure parts of the Changes view: the chip text, the words for a status, a refusal and a folder with no snapshots, the undo question and the rows of a diff.

const file = (path: string, added: number | null = 1, removed: number | null = 0, extra: Partial<ChangedFile> = {}): ChangedFile => ({ path, status: "modified", added, removed, ...extra });
const turn = (turnId: string, files: ChangedFile[]): TurnChanges => ({
  turnId,
  files,
  added: files.reduce((sum, one) => sum + (one.added ?? 0), 0),
  removed: files.reduce((sum, one) => sum + (one.removed ?? 0), 0),
});
const conflict = (details: Record<string, unknown>): AgentError => new AgentError({ code: "turn_changes_conflict", message: "refused", status: 409, details });

describe("chipText", () => {
  test.each([
    ["three files", turn("t", [file("a", 5, 1), file("b", 4, 3), file("c", 3, 0)]), "3 files +12 -4"],
    ["one file is singular", turn("t", [file("a", 1, 0)]), "1 file +1 -0"],
    ["only binary files show no counts", turn("t", [file("a", null, null), file("b", null, null)]), "2 files binary"],
    ["a binary file among text ones keeps the totals", turn("t", [file("a", 2, 2), file("b", null, null)]), "2 files +2 -2"],
    ["no file, no chip", turn("t", []), null],
  ])("%s", (_name, input, expected) => {
    expect(chipText(input)).toBe(expected);
  });
});

test.each([
  [file("a", 3, 1), "modified", "+3 -1"],
  [file("a", null, null, { status: "added" }), "added", "binary"],
  [file("b", 0, 4, { status: "deleted" }), "deleted", "+0 -4"],
  [file("b", 0, 0, { status: "renamed", from: "a" }), "renamed from a", "+0 -0"],
])("status and counts of %o", (input, status, counts) => {
  expect([statusLabel(input), countsText(input)]).toEqual([status, counts]);
});

describe("offMessage", () => {
  test.each([
    ["no_folder", "no working folder"],
    ["home_or_root", "home folder"],
    ["too_many_files", "too many files"],
    ["disabled", "turned off"],
    ["git_failed", "Git could not"],
    ["something_new", "(something_new)"],
  ])("%s", (reason, text) => {
    expect(offMessage(reason)).toContain(text);
  });
  test("the host's detail follows the text", () => {
    expect(offMessage("git_failed", "exit 128")).toEndWith(" exit 128");
  });
});

describe("conflictMessage", () => {
  test.each([
    ["files changed since", conflict({ conflicts: ["a.ts", "b.ts"], overlap: [] }), "2 files changed since this turn: a.ts, b.ts"],
    ["another session in the folder", conflict({ conflicts: [], overlap: ["ses_2"] }), "1 other session works in the same folder"],
    ["a later turn still running", conflict({ conflicts: [], overlap: [] }), "still running"],
    ["many files are capped", conflict({ conflicts: Array.from({ length: UNDO_LIST_CAP + 2 }, (_, at) => `f${at}`), overlap: [] }), "+2 more"],
  ])("%s", (_name, error, text) => {
    expect(conflictMessage(error)).toContain(text);
  });
  test.each([
    ["another code", new AgentError({ code: "session_not_found", message: "x" })],
    ["not an AgentError", new Error("boom")],
  ])("%s is not a conflict", (_name, error) => {
    expect(conflictMessage(error)).toBeNull();
  });
});

describe("the undo question", () => {
  const turns = [turn("t3", [file("c")]), turn("t2", [file("b"), file("a")]), turn("t1", [file("a")])];
  test.each([
    ["this turn", "t2", false, ["b", "a"]],
    ["this and later turns, each file once", "t1", true, ["c", "b", "a"]],
    ["an unknown turn", "tx", true, []],
  ])("undoFiles: %s", (_name, turnId, after, expected) => {
    expect(undoFiles(turns, turnId, after)).toEqual(expected);
  });
  test.each([
    ["names the files", ["a.ts", "b.ts"], false, "Put back this turn: a.ts, b.ts."],
    ["says the later turns go too", ["a.ts"], true, "Put back this turn and every later turn: a.ts."],
    ["caps a long list", Array.from({ length: UNDO_LIST_CAP + 3 }, (_, at) => `f${at}`), false, "+3 more"],
  ])("%s", (_name, files, after, text) => {
    expect(undoConfirmText(files, after)).toContain(text);
  });
});

test("hunkRows leads each hunk with its header and keeps the kinds of the lines", () => {
  const rows = hunkRows({
    hunks: [
      { header: "@@ -1,2 +1,2 @@", lines: [{ kind: "same", text: "a" }, { kind: "removed", text: "b" }, { kind: "added", text: "c" }] },
      { header: "@@ -9 +9 @@", lines: [{ kind: "added", text: "z" }] },
    ],
  });
  expect(rows).toEqual([
    { kind: "same", text: "@@ -1,2 +1,2 @@", header: true },
    { kind: "same", text: "a" },
    { kind: "removed", text: "b" },
    { kind: "added", text: "c" },
    { kind: "same", text: "@@ -9 +9 @@", header: true },
    { kind: "added", text: "z" },
  ]);
});
