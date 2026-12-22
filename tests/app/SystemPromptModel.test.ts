import { describe, expect, test } from "bun:test";

import {
  CompareKind,
  SystemPromptEventKind as K,
  SystemPromptKind,
  SystemPromptMode,
  SystemPromptPhase as P,
  canRestore,
  canShowHistory,
  canSwitchMode,
  compareOptions,
  compareValue,
  diffAgainst,
  draftTexts,
  editable,
  failure,
  initialModel,
  parseCompare,
  reduceSystemPrompt,
  restoreTexts,
  selectedText,
  shownText,
  showsSave,
  sourcesOf,
  versionInForce,
  versionRows,
  wireText,
} from "@agent-harness/app/features/settings/SystemPromptModel";
import type { SystemPromptEvent, SystemPromptModel, SystemPromptState } from "@agent-harness/app/features/settings/SystemPromptModel";

const BUILTIN = "Built-in.";
const version = (n: number, replacement: string | null, addition: string | null) => ({ version: n, at: "2026-01-01T00:00:00.000Z", source: "app", replacement, addition });
const host = (change: Partial<SystemPromptState> = {}): SystemPromptState => ({
  builtin: BUILTIN,
  replacement: null,
  addition: null,
  effective: BUILTIN,
  writable: true,
  revision: "r0",
  versions: [],
  ...change,
});
// v1 added "A"; v2 replaced the prompt with "Mine"; v3 changed the addition to "B"; in force: v3.
const withHistory = host({ replacement: "Mine", addition: "B", versions: [version(3, "Mine", "B"), version(2, "Mine", "A"), version(1, null, "A")] });

const fresh = initialModel(host());
const editing: SystemPromptModel = { ...fresh, mode: SystemPromptMode.Edit };
const dirty: SystemPromptModel = { ...editing, drafts: { replacement: "Edited." } };
const withVersions = initialModel(withHistory);
const comparing: SystemPromptModel = { ...withVersions, phase: P.Comparing, history: true, selected: 2, compare: { kind: CompareKind.Previous } };
const savingNow: SystemPromptModel = { ...dirty, phase: P.Saving, restoring: false, ticket: 1 };
const failed: SystemPromptModel = { ...dirty, phase: P.Failed, message: "down", ticket: 1 };
const discardingNow: SystemPromptModel = { ...dirty, phase: P.Discarding, resume: null };
const closedNow: SystemPromptModel = { ...fresh, phase: P.Closed };

type Row = readonly [name: string, from: SystemPromptModel, event: SystemPromptEvent, to: SystemPromptModel];

const rows: readonly Row[] = [
  // edit
  ["an edit in edit mode sets the draft of the tab", editing, { kind: K.Edit, text: "Edited." }, dirty],
  ["an edit in the addition tab sets the addition draft", { ...editing, tab: SystemPromptKind.Addition }, { kind: K.Edit, text: "Rule." }, { ...editing, tab: SystemPromptKind.Addition, drafts: { addition: "Rule." } }],
  ["editing back to the host's text drops the draft", dirty, { kind: K.Edit, text: BUILTIN }, editing],
  ["an edit in view mode is ignored", fresh, { kind: K.Edit, text: "Edited." }, fresh],
  ["an edit while saving is ignored", savingNow, { kind: K.Edit, text: "More." }, savingNow],
  ["an edit while a diff shows is ignored", { ...comparing, mode: SystemPromptMode.Edit }, { kind: K.Edit, text: "More." }, { ...comparing, mode: SystemPromptMode.Edit }],
  ["an edit after a failure drops the failure and keeps the text", failed, { kind: K.Edit, text: "More." }, { ...dirty, ticket: 1, drafts: { replacement: "More." } }],
  ["an edit of a read-only host is ignored", initialModel(host({ writable: false })), { kind: K.Edit, text: "x" }, initialModel(host({ writable: false }))],
  // mode and tab
  ["the edit mode is set", fresh, { kind: K.SetMode, mode: SystemPromptMode.Edit }, editing],
  ["the view mode is set and the drafts stay", dirty, { kind: K.SetMode, mode: SystemPromptMode.View }, { ...dirty, mode: SystemPromptMode.View }],
  ["a read-only host stays in view mode", initialModel(host({ writable: false })), { kind: K.SetMode, mode: SystemPromptMode.Edit }, initialModel(host({ writable: false }))],
  ["the mode is not changed while saving", savingNow, { kind: K.SetMode, mode: SystemPromptMode.View }, savingNow],
  ["a tab is selected and the other draft stays", dirty, { kind: K.SelectTab, tab: SystemPromptKind.Addition }, { ...dirty, tab: SystemPromptKind.Addition }],
  ["a tab is selected while a diff shows", comparing, { kind: K.SelectTab, tab: SystemPromptKind.Addition }, { ...comparing, tab: SystemPromptKind.Addition }],
  ["a tab is not selected while saving", savingNow, { kind: K.SelectTab, tab: SystemPromptKind.Addition }, savingNow],
  // history and diff
  ["the history toggle opens the column", withVersions, { kind: K.ToggleHistory }, { ...withVersions, history: true }],
  ["the history toggle closes the column", { ...withVersions, history: true }, { kind: K.ToggleHistory }, withVersions],
  ["the history toggle from a diff closes both", comparing, { kind: K.ToggleHistory }, { ...withVersions, phase: P.Idle, history: false }],
  ["the history toggle with no version does nothing", fresh, { kind: K.ToggleHistory }, fresh],
  ["a version is selected and compares with the previous", { ...withVersions, history: true }, { kind: K.SelectVersion, version: 2 }, comparing],
  ["Built-in can be selected", { ...withVersions, history: true }, { kind: K.SelectVersion, version: 0 }, { ...comparing, selected: 0 }],
  ["another version is selected from a diff, against the previous again", { ...comparing, compare: { kind: CompareKind.Current } }, { kind: K.SelectVersion, version: 3 }, { ...comparing, selected: 3 }],
  ["the same version again goes back to the editor with the column open", comparing, { kind: K.SelectVersion, version: 2 }, { ...withVersions, history: true }],
  ["a version that is not in the history is ignored", { ...withVersions, history: true }, { kind: K.SelectVersion, version: 9 }, { ...withVersions, history: true }],
  ["the compare target is set", comparing, { kind: K.SetCompare, compare: { kind: CompareKind.Version, version: 1 } }, { ...comparing, compare: { kind: CompareKind.Version, version: 1 } }],
  ["a compare target without a diff is ignored", withVersions, { kind: K.SetCompare, compare: { kind: CompareKind.Current } }, withVersions],
  ["deselect goes back to the editor with the column open", comparing, { kind: K.Deselect }, { ...withVersions, history: true }],
  ["deselect without a diff does nothing", withVersions, { kind: K.Deselect }, withVersions],
  // save and restore
  ["save of drafts starts a save with the next ticket", dirty, { kind: K.Save }, { ...dirty, phase: P.Saving, restoring: false, ticket: 1 }],
  ["save again after a failure retries", failed, { kind: K.Save }, { ...dirty, phase: P.Saving, restoring: false, ticket: 2 }],
  ["save with no draft does nothing", editing, { kind: K.Save }, editing],
  ["a second save while saving does nothing", savingNow, { kind: K.Save }, savingNow],
  ["restore of an older version starts a save and drops the drafts", { ...comparing, drafts: { addition: "x" } }, { kind: K.Restore }, { ...withVersions, history: true, phase: P.Saving, restoring: true, ticket: 1 }],
  ["restore of the version in force does nothing", { ...comparing, selected: 3 }, { kind: K.Restore }, { ...comparing, selected: 3 }],
  ["restore without a diff does nothing", withVersions, { kind: K.Restore }, withVersions],
  ["restore of Built-in is a save", { ...comparing, selected: 0 }, { kind: K.Restore }, { ...withVersions, history: true, phase: P.Saving, restoring: true, ticket: 1 }],
  ["the answer of the current save makes it idle with the new host view and no drafts", savingNow, { kind: K.Saved, ticket: 1, host: host({ replacement: "Edited." }) }, { ...fresh, mode: SystemPromptMode.Edit, host: host({ replacement: "Edited." }), ticket: 1 }],
  ["the answer of an old save is ignored", savingNow, { kind: K.Saved, ticket: 0, host: host({ replacement: "Old." }) }, savingNow],
  ["a late answer in another phase is ignored", dirty, { kind: K.Saved, ticket: 0, host: host() }, dirty],
  ["a refusal of the current save fails it and keeps the drafts", savingNow, { kind: K.Rejected, ticket: 1, message: "too large" }, { ...failed, message: "too large" }],
  ["a refusal of an old save is ignored", savingNow, { kind: K.Rejected, ticket: 0, message: "old" }, savingNow],
  // sync
  ["the host view replaces the old one and keeps an edit", dirty, { kind: K.Sync, host: host({ revision: "r1" }) }, { ...dirty, host: host({ revision: "r1" }) }],
  ["a draft equal to the new host text is dropped", dirty, { kind: K.Sync, host: host({ replacement: "Edited." }) }, { ...editing, host: host({ replacement: "Edited." }) }],
  ["a diff of a version that left the history goes back to the editor", comparing, { kind: K.Sync, host: host({ replacement: "Mine", addition: "B", versions: [version(4, "Mine", "B")] }) }, { ...withVersions, history: true, host: host({ replacement: "Mine", addition: "B", versions: [version(4, "Mine", "B")] }) }],
  ["the host view during a save keeps the ticket and the phase", savingNow, { kind: K.Sync, host: host({ revision: "r1" }) }, { ...savingNow, host: host({ revision: "r1" }) }],
  ["sync after closing is ignored", closedNow, { kind: K.Sync, host: host({ revision: "r1" }) }, closedNow],
  // close
  ["closing with nothing edited closes", fresh, { kind: K.RequestClose }, closedNow],
  ["closing with drafts asks first", dirty, { kind: K.RequestClose }, discardingNow],
  ["closing from a diff with drafts asks and remembers the diff", { ...comparing, drafts: { addition: "x" } }, { kind: K.RequestClose }, { ...withVersions, history: true, drafts: { addition: "x" }, phase: P.Discarding, resume: { selected: 2, compare: { kind: CompareKind.Previous } } }],
  ["closing while saving is ignored", savingNow, { kind: K.RequestClose }, savingNow],
  ["keeping the edits goes back", discardingNow, { kind: K.KeepEditing }, dirty],
  ["keeping the edits goes back to the diff it came from", { ...withVersions, history: true, drafts: { addition: "x" }, phase: P.Discarding, resume: { selected: 2, compare: { kind: CompareKind.Previous } } }, { kind: K.KeepEditing }, { ...comparing, drafts: { addition: "x" } }],
  ["discarding closes", discardingNow, { kind: K.Discard }, { ...dirty, phase: P.Closed }],
  ["discard without a question does nothing", dirty, { kind: K.Discard }, dirty],
  ["closed is final", closedNow, { kind: K.SetMode, mode: SystemPromptMode.Edit }, closedNow],
];

const strip = (model: SystemPromptModel) => JSON.parse(JSON.stringify(model));

describe("the system prompt dialog model", () => {
  test.each(rows)("%s", (_name, from, event, to) => {
    expect(strip(reduceSystemPrompt(from, event))).toEqual(strip(to));
  });

  test("the text shown is the draft, else the host's file, else the built-in text or nothing", () => {
    const addition = { ...dirty, tab: SystemPromptKind.Addition };
    expect([shownText(fresh), shownText(dirty), shownText(withVersions), shownText({ ...fresh, tab: SystemPromptKind.Addition }), shownText(addition), shownText({ ...withVersions, tab: SystemPromptKind.Addition })]).toEqual([BUILTIN, "Edited.", "Mine", "", "", "B"]);
  });

  test("both texts as saved: a draft is sent, a blank draft removes, an untouched text stays", () => {
    expect(draftTexts({ ...withVersions, drafts: { replacement: "New." } })).toEqual({ replacement: "New.", addition: "B" });
    expect(draftTexts({ ...withVersions, drafts: { addition: "  " } })).toEqual({ replacement: "Mine", addition: null });
  });
});

describe("what the state allows", () => {
  test.each([
    ["fresh", fresh, { save: false, mode: true, history: false, editable: false, failure: null }],
    ["editing", editing, { save: false, mode: true, history: false, editable: true, failure: null }],
    ["dirty", dirty, { save: true, mode: true, history: false, editable: true, failure: null }],
    ["failed", failed, { save: true, mode: true, history: false, editable: true, failure: "down" }],
    ["saving", savingNow, { save: true, mode: false, history: false, editable: false, failure: null }],
    ["a diff", comparing, { save: false, mode: false, history: true, editable: false, failure: null }],
    ["a read-only host", initialModel(host({ writable: false })), { save: false, mode: false, history: false, editable: false, failure: null }],
  ])("%s", (_name, model, expected) => {
    expect({ save: showsSave(model), mode: canSwitchMode(model), history: canShowHistory(model), editable: editable(model), failure: failure(model) }).toEqual(expected);
  });

  test.each([
    ["an older version", 2, true],
    ["the version in force", 3, false],
    ["Built-in", 0, true],
  ])("restore for %s is %p", (_name, selected, expected) => {
    expect(canRestore({ ...comparing, selected } as SystemPromptModel)).toBe(expected);
  });
});

describe("the history rows and the diff", () => {
  const diff = (selected: number, compare: Parameters<typeof diffAgainst>[0]["compare"], tab: SystemPromptKind = SystemPromptKind.Addition) => {
    const model = { ...comparing, selected, compare, tab } as Parameters<typeof diffAgainst>[0];
    return { against: diffAgainst(model), shown: selectedText(model) };
  };

  test("the rows are the versions newest first, then Built-in", () => {
    expect(versionRows(withHistory).map((row) => row.version)).toEqual([3, 2, 1, 0]);
  });

  test("the version in force is the newest when it matches the files, and none when the files changed outside", () => {
    expect([versionInForce(withHistory), versionInForce(host({ ...withHistory, addition: "Edited by hand" })), versionInForce(host())]).toEqual([3, null, 0]);
  });

  test.each([
    ["the previous of v3 is v2", 3, { kind: CompareKind.Previous }, { label: "v2", text: "A" }, "B"],
    ["the previous of v2 is v1", 2, { kind: CompareKind.Previous }, { label: "v1", text: "A" }, "A"],
    ["the previous of v1 is Built-in", 1, { kind: CompareKind.Previous }, { label: "Built-in", text: "" }, "A"],
    ["the current text", 2, { kind: CompareKind.Current }, { label: "Current", text: "B" }, "A"],
    ["a chosen version", 3, { kind: CompareKind.Version, version: 1 }, { label: "v1", text: "A" }, "B"],
    ["Built-in chosen", 3, { kind: CompareKind.Version, version: 0 }, { label: "Built-in", text: "" }, "B"],
  ] as const)("the addition: %s", (_name, selected, compare, against, shown) => {
    expect(diff(selected, compare)).toEqual({ against, shown });
  });

  test("the prompt tab shows the built-in text for a version with no replacement", () => {
    expect(diff(1, { kind: CompareKind.Previous }, SystemPromptKind.Replacement)).toEqual({ against: { label: "Built-in", text: BUILTIN }, shown: BUILTIN });
    expect(diff(2, { kind: CompareKind.Previous }, SystemPromptKind.Replacement).shown).toBe("Mine");
  });

  test("a restore saves both texts of the selected version", () => {
    expect([restoreTexts(comparing as Parameters<typeof restoreTexts>[0]), restoreTexts({ ...comparing, selected: 0 } as Parameters<typeof restoreTexts>[0])]).toEqual([
      { replacement: "Mine", addition: "A" },
      { replacement: null, addition: null },
    ]);
  });

  test("the compare options are Previous, Current and every other row", () => {
    expect(compareOptions(withHistory, 2).map((option) => option.value)).toEqual(["previous", "current", "v3", "v1", "v0"]);
  });

  test.each([["previous"], ["current"], ["v4"], ["v0"]])("the select value %p reads back", (value) => {
    expect(compareValue(parseCompare(value))).toBe(value);
  });
});

describe("the source of the prompt and the text sent", () => {
  test.each([
    ["no file", { replacement: null, addition: null }, ["builtin"]] as const,
    ["an addition", { replacement: null, addition: "x" }, ["added"]] as const,
    ["a replacement", { replacement: "x", addition: null }, ["replaced"]] as const,
    ["both", { replacement: "x", addition: "y" }, ["replaced", "added"]] as const,
  ])("%s", (_name, state, expected) => {
    expect(sourcesOf(state)).toEqual(expected);
  });

  test.each([["", null], ["  \n", null], ["Rule.", "Rule."]])("a text %p is sent as %p", (text, sent) => {
    expect(wireText(text)).toBe(sent);
  });
});
