import { describe, expect, test } from "bun:test";

import {
  SELECTION_MENU_CLOSED,
  SelectionCreateTarget,
  SelectionMenuEventType as E,
  SelectionMenuKind as K,
  hasNonEmptySelection,
  reduceSelectionMenu,
  selectionMenuAvailability,
} from "@agent-harness/app/features/chat/ComposerSelectionMenuState";
import type { SelectionMenuEvent, SelectionMenuState, SelectionRange } from "@agent-harness/app/features/chat/ComposerSelectionMenuState";
import { SKILL_NAME_RULE, checkSkillForm } from "@agent-harness/app/features/settings/Skills";


const point = { x: 120, y: 240 };
const otherPoint = { x: 40, y: 80 };
const selected: SelectionRange = { from: 4, to: 18, text: "Review for bugs" };
const blankSelected: SelectionRange = { from: 0, to: 3, text: "   " };
const emptySelection: SelectionRange = { from: 4, to: 4, text: "" };

const menuWithSelection: SelectionMenuState = { kind: K.MenuOpen, point, selection: selected };
const menuWithoutSelection: SelectionMenuState = { kind: K.MenuOpen, point, selection: emptySelection };
const menuWithWhitespace: SelectionMenuState = { kind: K.MenuOpen, point, selection: blankSelected };
const creatingPrompt: SelectionMenuState = { kind: K.CreatingPrompt, initialBody: "Review for bugs" };
const creatingSkill: SelectionMenuState = { kind: K.CreatingSkill, initialBody: "Review for bugs" };

describe("reduceSelectionMenu", () => {
  test.each<[string, SelectionMenuState, SelectionMenuEvent, SelectionMenuState]>([
    ["right-click opens menu with point and selection", SELECTION_MENU_CLOSED, { type: E.Opened, point, selection: selected }, menuWithSelection],
    ["right-click while menu is open moves menu and refreshes selection", menuWithSelection, { type: E.Opened, point: otherPoint, selection: emptySelection }, { kind: K.MenuOpen, point: otherPoint, selection: emptySelection }],
    ["right-click while creating prompt does not replace the open dialog", creatingPrompt, { type: E.Opened, point, selection: emptySelection }, creatingPrompt],
    ["right-click while creating skill does not replace the open dialog", creatingSkill, { type: E.Opened, point, selection: emptySelection }, creatingSkill],
    ["menu closed from menu_open returns to closed", menuWithSelection, { type: E.MenuClosed }, SELECTION_MENU_CLOSED],
    ["late menu_closed after transitioning to creating_prompt is ignored", creatingPrompt, { type: E.MenuClosed }, creatingPrompt],
    ["late menu_closed after transitioning to creating_skill is ignored", creatingSkill, { type: E.MenuClosed }, creatingSkill],
    ["choosing Prompt from a non-empty selection opens creating_prompt with exact text", menuWithSelection, { type: E.CreateChosen, target: SelectionCreateTarget.Prompt }, creatingPrompt],
    ["choosing Skill from a non-empty selection opens creating_skill with exact text", menuWithSelection, { type: E.CreateChosen, target: SelectionCreateTarget.Skill }, creatingSkill],
    ["choosing Prompt when selection is empty stays in menu_open", menuWithoutSelection, { type: E.CreateChosen, target: SelectionCreateTarget.Prompt }, menuWithoutSelection],
    ["choosing Skill when selection is whitespace-only stays in menu_open", menuWithWhitespace, { type: E.CreateChosen, target: SelectionCreateTarget.Skill }, menuWithWhitespace],
    ["choosing Prompt while closed is ignored", SELECTION_MENU_CLOSED, { type: E.CreateChosen, target: SelectionCreateTarget.Prompt }, SELECTION_MENU_CLOSED],
    ["closing prompt dialog closes creating_prompt", creatingPrompt, { type: E.DialogClosed, kind: K.CreatingPrompt }, SELECTION_MENU_CLOSED],
    ["stale prompt dialog close does not close creating_skill", creatingSkill, { type: E.DialogClosed, kind: K.CreatingPrompt }, creatingSkill],
    ["closing skill dialog closes creating_skill", creatingSkill, { type: E.DialogClosed, kind: K.CreatingSkill }, SELECTION_MENU_CLOSED],
    ["reset closes any open state", creatingSkill, { type: E.Reset }, SELECTION_MENU_CLOSED],
  ])("%s", (_label, from, event, to) => {
    expect(reduceSelectionMenu(from, event)).toEqual(to);
  });
});

describe("selectionMenuAvailability", () => {
  test.each<[string, SelectionRange, string, boolean, ReturnType<typeof selectionMenuAvailability>]>([
    [
      "editable with non-empty selection",
      selected,
      "Say Review for bugs",
      false,
      { canUndo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canCreateFromSelection: true },
    ],
    [
      "editable with whitespace-only selection allows cut/copy but disables create from selection",
      blankSelected,
      "   hello",
      false,
      { canUndo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canCreateFromSelection: false },
    ],
    [
      "editable with empty draft and no selection",
      emptySelection,
      "",
      false,
      { canUndo: true, canCut: false, canCopy: false, canPaste: true, canSelectAll: false, canCreateFromSelection: false },
    ],
    [
      "read-only with non-empty selection keeps copy, select all and create from selection",
      selected,
      "Say Review for bugs",
      true,
      { canUndo: false, canCut: false, canCopy: true, canPaste: false, canSelectAll: true, canCreateFromSelection: true },
    ],
  ])("%s", (_label, selection, draft, readOnly, expected) => {
    expect(selectionMenuAvailability(selection, draft, readOnly)).toEqual(expected);
  });

  test.each<[SelectionRange, boolean]>([
    [selected, true],
    [blankSelected, false],
    [emptySelection, false],
  ])("hasNonEmptySelection(%o) === %p", (selection, expected) => {
    expect(hasNonEmptySelection(selection)).toBe(expected);
  });
});

describe("checkSkillForm & SKILL_NAME_RULE", () => {
  test.each<[string, boolean]>([
    ["code-review", true],
    ["a1-b2-c3", true],
    ["simple", true],
    ["1bad", false],
    ["Bad-Case", false],
    ["under_score", false],
    ["double--hyphen", false],
    ["trailing-", false],
    ["namespace:skill", false],
  ])("SKILL_NAME_RULE.test(%j) === %p", (name, valid) => {
    expect(SKILL_NAME_RULE.test(name)).toBe(valid);
  });

  test.each<[string, { name: string; description: string; body: string }, readonly string[], readonly string[]]>([
    ["valid skill", { name: "check-types", description: "Run typecheck and summarize errors", body: "Run bun run typecheck." }, [], []],
    ["missing all fields", { name: " ", description: " ", body: " " }, [], ["Give the skill a name.", "Give the skill a one-line description.", "The instructions of the skill are empty."]],
    ["invalid name rule", { name: "Bad_Name", description: "Desc", body: "Body" }, [], ['"Bad_Name" is not a skill name: lowercase words joined by single hyphens.']],
    ["taken skill name", { name: "house-style", description: "Desc", body: "Body" }, ["house-style"], ["A skill named $house-style already exists."]],
  ])("%s", (_label, form, taken, expected) => {
    expect(checkSkillForm(form, taken)).toEqual(expected);
  });
});
