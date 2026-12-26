import { describe, expect, test } from "bun:test";

import { SkillEditEventKind as K, SkillEditState as S, VIEWING, canSaveSkill, reduceSkillEdit } from "@agent-harness/app/features/skills/SkillEdit";
import type { SkillEdit, SkillEditEvent } from "@agent-harness/app/features/skills/SkillEdit";

const editing: SkillEdit = { state: S.Editing, draft: "b" };
const saving: SkillEdit = { state: S.Saving, draft: "b" };
const failed: SkillEdit = { state: S.Failed, draft: "b", message: "no" };

describe("reduceSkillEdit", () => {
  test.each<[string, SkillEdit, SkillEditEvent, SkillEdit]>([
    ["edit opens the draft", VIEWING, { kind: K.Edit, source: "a" }, { state: S.Editing, draft: "a" }],
    ["change updates the draft", editing, { kind: K.Change, draft: "c" }, { state: S.Editing, draft: "c" }],
    ["change after a failure edits again", failed, { kind: K.Change, draft: "c" }, { state: S.Editing, draft: "c" }],
    ["save writes", editing, { kind: K.Save }, saving],
    ["retry from a failure writes", failed, { kind: K.Save }, saving],
    ["saved returns to viewing", saving, { kind: K.Saved }, VIEWING],
    ["rejected keeps the draft", saving, { kind: K.Rejected, message: "no" }, failed],
    ["cancel discards the draft", editing, { kind: K.Cancel }, VIEWING],
    ["cancel while saving is ignored", saving, { kind: K.Cancel }, saving],
    ["a stale saved while viewing is ignored", VIEWING, { kind: K.Saved }, VIEWING],
    ["a change while saving is ignored", saving, { kind: K.Change, draft: "x" }, saving],
  ])("%s", (_, from, event, to) => {
    expect(reduceSkillEdit(from, event)).toEqual(to);
  });

  test.each<[string, SkillEdit, boolean]>([
    ["unchanged", { state: S.Editing, draft: "a" }, false],
    ["empty", { state: S.Editing, draft: "  " }, false],
    ["changed", editing, true],
    ["saving", saving, false],
  ])("canSaveSkill: %s", (_, edit, expected) => {
    expect(canSaveSkill(edit, "a")).toBe(expected);
  });

  test("canSaveSkill refuses a draft with problems", () => {
    expect(canSaveSkill(editing, "a", 1)).toBe(false);
    expect(canSaveSkill(failed, "a", 1)).toBe(false);
  });
});
