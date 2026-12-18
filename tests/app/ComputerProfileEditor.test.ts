import { describe, expect, test } from "bun:test";

import { ComputerProfileErrorCode } from "../../packages/core/src/ComputerProfiles";
import {
  type ComputerProfileEditorState, type ComputerProfileEvent, ComputerProfileEventKind as K, canSave, CLOSED_COMPUTER_PROFILE_EDITOR as closed, draftErrors,
  emptyAllowListWarning, emptyProfileDraft, isOpen, nameClash, OutdatedReason, outdatedNotice, patternRefusal, type ProfileDraft, previewWindow, reduceComputerProfileEditor,
} from "@agent-harness/app/features/settings/ComputerProfileEditor";

// The computer profile editor as a transition table (one row per state and event), then the draft checks and the window preview.

const draft: ProfileDraft = { name: "Office", description: "", mode: "deny_list", patterns: "process:cmd.exe\ntitle:*bank*" };
const target = { id: "office", revision: "aaaaaaaaaaaa" };
const blank = { ...draft, name: "  " };
const taken = { code: ComputerProfileErrorCode.NameTaken, message: "name taken" };

const fresh: ComputerProfileEditorState = { kind: "new", draft };
const editing: ComputerProfileEditorState = { kind: "editing", target, draft };
const outdated: ComputerProfileEditorState = { kind: "outdated", target, draft, reason: OutdatedReason.Changed };
const saving: ComputerProfileEditorState = { kind: "saving", target, draft };
const savingNew: ComputerProfileEditorState = { kind: "saving", target: null, draft };
const failed: ComputerProfileEditorState = { kind: "failed", target, draft, error: taken };
const failedNew: ComputerProfileEditorState = { kind: "failed", target: null, draft, error: taken };
const source = { ...target, name: "Office", description: "", mode: "deny_list" as const, patterns: ["process:cmd.exe", "title:*bank*"] };
const patch = { name: "Work" };
const changed = { ...draft, name: "Work" };

describe("the editor's transitions", () => {
  test.each<[what: string, from: ComputerProfileEditorState, event: ComputerProfileEvent, to: ComputerProfileEditorState]>([
    ["open_new from closed", closed, { kind: K.OpenNew }, { kind: "new", draft: emptyProfileDraft() }],
    ["open_new while saving is ignored", saving, { kind: K.OpenNew }, saving],
    ["open_edit carries the id and revision", closed, { kind: K.OpenEdit, profile: source }, editing],
    ["open_edit clears an outdated mark", outdated, { kind: K.OpenEdit, profile: source }, editing],
    ["open_edit while saving is ignored", saving, { kind: K.OpenEdit, profile: source }, saving],
    ["change a new draft", fresh, { kind: K.Change, patch }, { kind: "new", draft: changed }],
    ["change an edit", editing, { kind: K.Change, patch }, { kind: "editing", target, draft: changed }],
    ["change keeps the outdated mark", outdated, { kind: K.Change, patch }, { ...outdated, draft: changed } as ComputerProfileEditorState],
    ["change from failed goes back to editing", failed, { kind: K.Change, patch }, { kind: "editing", target, draft: changed }],
    ["change from failed on a new draft goes back to new", failedNew, { kind: K.Change, patch }, { kind: "new", draft: changed }],
    ["change when closed is ignored", closed, { kind: K.Change, patch }, closed],
    ["change while saving is ignored", saving, { kind: K.Change, patch }, saving],
    ["save a new draft", fresh, { kind: K.Save }, savingNew],
    ["save an edit", editing, { kind: K.Save }, saving],
    ["save an outdated draft", outdated, { kind: K.Save }, saving],
    ["retry from failed", failed, { kind: K.Save }, saving],
    ["save with a blank name is refused", { kind: "new", draft: blank }, { kind: K.Save }, { kind: "new", draft: blank }],
    ["save while saving is ignored", saving, { kind: K.Save }, saving],
    ["saved closes", saving, { kind: K.Saved }, closed],
    ["a stale saved when closed is ignored", closed, { kind: K.Saved }, closed],
    ["a stale saved while editing is ignored", editing, { kind: K.Saved }, editing],
    ["rejected keeps the draft and the target", saving, { kind: K.Rejected, error: taken }, failed],
    ["rejected for a new draft", savingNew, { kind: K.Rejected, error: taken }, failedNew],
    ["a stale rejected while editing is ignored", editing, { kind: K.Rejected, error: taken }, editing],
    ["cancel closes a failed draft", failed, { kind: K.Cancel }, closed],
    ["outdated marks an edit", editing, { kind: K.Outdated, reason: OutdatedReason.Changed }, outdated],
    ["outdated: the profile vanished", editing, { kind: K.Outdated, reason: OutdatedReason.Removed }, { ...outdated, reason: OutdatedReason.Removed } as ComputerProfileEditorState],
    ["outdated does not touch a new draft", fresh, { kind: K.Outdated, reason: OutdatedReason.Changed }, fresh],
    ["outdated while saving is ignored", saving, { kind: K.Outdated, reason: OutdatedReason.Changed }, saving],
  ])("%s", (_what, from, event, to) => {
    expect(reduceComputerProfileEditor(from, event)).toEqual(to);
  });

  test("what the state shows", () => {
    expect(isOpen(closed)).toBe(false);
    expect(isOpen(failed)).toBe(true);
    expect(nameClash(failed)).toBe("name taken");
    expect(nameClash(editing)).toBeNull();
    expect(patternRefusal({ ...failed, error: { code: ComputerProfileErrorCode.InvalidPattern, message: "bad" } })).toBe("bad");
    expect(outdatedNotice(outdated)).toContain("changed");
    expect(outdatedNotice({ ...outdated, reason: OutdatedReason.Removed } as ComputerProfileEditorState)).toContain("removed");
    expect(outdatedNotice(editing)).toBeNull();
  });
});

describe("the draft checks", () => {
  test.each<[what: string, patch: Partial<ProfileDraft>, valid: boolean, field: "name" | "description" | "patterns" | null]>([
    ["a good draft", {}, true, null],
    ["a blank name", { name: "   " }, false, "name"],
    ["a name that is too long", { name: "a".repeat(81) }, false, "name"],
    ["a description that is too long", { description: "a".repeat(301) }, false, "description"],
    ["a pattern with no prefix", { patterns: "notepad.exe" }, false, "patterns"],
    ["a process with a path", { patterns: "process:c:\\a\\b.exe" }, false, "patterns"],
    ["a title of only stars", { patterns: "title:**" }, false, "patterns"],
    ["no pattern in a deny list", { patterns: "" }, true, null],
    ["blank lines are ignored", { patterns: "\n process:a.exe \n\n" }, true, null],
  ])("%s", (_what, change, valid, field) => {
    const next = { ...draft, ...change };
    expect(canSave({ kind: "new", draft: next })).toBe(valid);
    expect(Object.entries(draftErrors(next)).filter(([, text]) => text !== null).map(([key]) => key)).toEqual(field === null ? [] : [field]);
  });

  test.each([
    ["allow list, no pattern", { mode: "allow_list" as const, patterns: "" }, true],
    ["allow list with a pattern", { mode: "allow_list" as const, patterns: "process:a.exe" }, false],
    ["deny list, no pattern", { mode: "deny_list" as const, patterns: "" }, false],
  ])("empty allow list warning: %s", (_what, change, warn) => {
    expect(emptyAllowListWarning({ ...draft, ...change })).toBe(warn);
  });
});

describe("the window preview", () => {
  const allow: ProfileDraft = { ...draft, mode: "allow_list", patterns: "process:notepad.exe\ntitle:*report*" };
  test.each<[what: string, from: ProfileDraft, process: string, title: string, verdict: string, rule: string]>([
    ["deny list: a named process, any case", draft, "CMD.EXE", "", "refused", "deny"],
    ["deny list: a title glob", draft, "x.exe", "My Bank - Home", "refused", "deny"],
    ["deny list: any other window", draft, "x.exe", "Notes", "allowed", "allowed"],
    ["allow list: a named process", allow, "Notepad.exe", "", "allowed", "allowed"],
    ["allow list: a named title", allow, "x.exe", "Q3 Report", "allowed", "allowed"],
    ["allow list: another window", allow, "x.exe", "Notes", "refused", "not_in_allow"],
    ["bad patterns give no answer", { ...draft, patterns: "nope" }, "x.exe", "Notes", "invalid", "bad_patterns"],
  ])("%s", (_what, from, processName, title, verdict, rule) => {
    expect(previewWindow(from, { processName, title })).toMatchObject({ verdict, rule });
  });
  test("the text never lists the patterns", () => {
    expect(previewWindow(draft, { processName: "cmd.exe", title: "" }).text).not.toContain("cmd.exe");
  });
});
