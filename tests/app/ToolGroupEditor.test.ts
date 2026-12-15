import { describe, expect, test } from "bun:test";

import { ToolGroupErrorCode } from "../../packages/core/src/ToolGroups";
import {
  canSave, type EditorEvent, EditorEventKind as K, type EditorState, IDLE_EDITOR, isDerivedRefusal, isOpen, isOutdated, nameError, reduceEditor,
} from "@agent-harness/app/features/settings/ToolGroupEditor";

// The group editor as a transition table: one row per (state, event) pair.

const draft = { id: "web", name: "Web", description: "", members: ["browser_*"] };
const blank = { ...draft, name: "  " };
const derived = { code: ToolGroupErrorCode.Derived, message: "derived" };
const taken = { code: ToolGroupErrorCode.NameTaken, message: "name taken" };

const idle: EditorState = IDLE_EDITOR;
const editing: EditorState = { phase: "editing", draft, outdated: false };
const outdated: EditorState = { phase: "editing", draft, outdated: true };
const saving: EditorState = { phase: "saving", draft };
const failed: EditorState = { phase: "failed", draft, error: derived };

describe("the editor's transitions", () => {
  test.each<[what: string, from: EditorState, event: EditorEvent, to: EditorState]>([
    ["open from idle: a new group", idle, { kind: K.Open, group: null }, { phase: "editing", draft: { id: null, name: "", description: "", members: [] }, outdated: false }],
    ["open from idle: a group", idle, { kind: K.Open, group: draft }, editing],
    ["open while editing starts over", outdated, { kind: K.Open, group: draft }, editing],
    ["change while editing", editing, { kind: K.Change, patch: { name: "Net" } }, { phase: "editing", draft: { ...draft, name: "Net" }, outdated: false }],
    ["a later change keeps the outdated mark", outdated, { kind: K.Change, patch: { name: "Net" } }, { phase: "editing", draft: { ...draft, name: "Net" }, outdated: true }],
    ["change from failed goes back to editing", failed, { kind: K.Change, patch: { name: "Net" } }, { phase: "editing", draft: { ...draft, name: "Net" }, outdated: false }],
    ["change in idle is ignored", idle, { kind: K.Change, patch: { name: "x" } }, idle],
    ["change while saving is ignored", saving, { kind: K.Change, patch: { name: "x" } }, saving],
    ["save with a name", editing, { kind: K.Save }, saving],
    ["save with an empty name is refused", { phase: "editing", draft: blank, outdated: false }, { kind: K.Save }, { phase: "editing", draft: blank, outdated: false }],
    ["retry save from failed", failed, { kind: K.Save }, saving],
    ["save in idle is ignored", idle, { kind: K.Save }, idle],
    ["save while saving is ignored", saving, { kind: K.Save }, saving],
    ["saved closes", saving, { kind: K.Saved }, idle],
    ["a stale saved while editing is ignored", editing, { kind: K.Saved }, editing],
    ["a stale saved in idle is ignored", idle, { kind: K.Saved }, idle],
    ["a stale saved in failed is ignored", failed, { kind: K.Saved }, failed],
    ["rejected for a derived id keeps the draft", saving, { kind: K.Rejected, error: derived }, failed],
    ["rejected for a name clash keeps the draft", saving, { kind: K.Rejected, error: taken }, { phase: "failed", draft, error: taken }],
    ["a stale rejected while editing is ignored", editing, { kind: K.Rejected, error: taken }, editing],
    ["a stale rejected in idle is ignored", idle, { kind: K.Rejected, error: taken }, idle],
    ["cancel from idle", idle, { kind: K.Cancel }, idle],
    ["cancel from editing", editing, { kind: K.Cancel }, idle],
    ["cancel from saving", saving, { kind: K.Cancel }, idle],
    ["cancel from failed", failed, { kind: K.Cancel }, idle],
    ["outdated while editing marks it", editing, { kind: K.Outdated }, outdated],
    ["outdated in idle is ignored", idle, { kind: K.Outdated }, idle],
    ["outdated while saving is ignored", saving, { kind: K.Outdated }, saving],
    ["outdated in failed is ignored", failed, { kind: K.Outdated }, failed],
  ])("%s", (_what, from, event, to) => {
    expect(reduceEditor(from, event)).toEqual(to);
  });
});

describe("what the state offers", () => {
  test.each<[what: string, state: EditorState, open: boolean, save: boolean, stale: boolean]>([
    ["idle", idle, false, false, false],
    ["editing", editing, true, true, false],
    ["editing, outdated", outdated, true, true, true],
    ["editing without a name", { phase: "editing", draft: blank, outdated: false }, true, false, false],
    ["saving", saving, true, false, false],
    ["failed", failed, true, true, false],
  ])("%s", (_what, state, open, save, stale) => {
    expect([isOpen(state), canSave(state), isOutdated(state)]).toEqual([open, save, stale]);
  });

  test("a refusal is told apart by its code", () => {
    expect([nameError({ ...failed, error: taken }), nameError(failed), isDerivedRefusal(failed), isDerivedRefusal({ ...failed, error: taken })]).toEqual(["name taken", null, true, false]);
  });
});
