import { describe, expect, test } from "bun:test";

import {
  SystemPromptEventKind as K,
  SystemPromptPhase as P,
  canReset,
  canSave,
  confirmingReset,
  failure,
  initialDraft,
  reduceSystemPrompt,
  saving,
  shownText,
  sourcesOf,
  wireText,
} from "@agent-harness/app/features/settings/SystemPromptModel";
import type { SystemPromptDraft, SystemPromptEvent } from "@agent-harness/app/features/settings/SystemPromptModel";

const BUILTIN = "Built-in.";
const clean = initialDraft(null, BUILTIN);
const cleanFile = initialDraft("Mine.", BUILTIN);
const dirty: SystemPromptDraft = { phase: P.Dirty, saved: null, start: BUILTIN, ticket: 0, text: "Edited." };
const failed: SystemPromptDraft = { phase: P.Failed, saved: null, start: BUILTIN, ticket: 1, text: "Edited.", message: "down" };
const confirming: SystemPromptDraft = { phase: P.ConfirmingReset, saved: "Mine.", start: BUILTIN, ticket: 0, text: "Mine." };
const savingNow: SystemPromptDraft = { phase: P.Saving, saved: null, start: BUILTIN, ticket: 1, text: "Edited.", removing: false };

type Row = readonly [name: string, from: SystemPromptDraft, event: SystemPromptEvent, to: SystemPromptDraft];

const rows: readonly Row[] = [
  ["an edit makes it dirty", clean, { kind: K.Edit, text: "Edited." }, dirty],
  ["editing back to the shown text makes it clean", dirty, { kind: K.Edit, text: BUILTIN }, clean],
  ["an edit after a failure drops the failure", failed, { kind: K.Edit, text: "More." }, { ...dirty, ticket: 1, text: "More." }],
  ["an edit while saving is ignored", savingNow, { kind: K.Edit, text: "More." }, savingNow],
  ["save of a dirty text starts a save with the next ticket", dirty, { kind: K.Save }, { phase: P.Saving, saved: null, start: BUILTIN, ticket: 1, text: "Edited.", removing: false }],
  ["save again after a failure retries", failed, { kind: K.Save }, { ...savingNow, ticket: 2 }],
  ["save of a clean text does nothing", clean, { kind: K.Save }, clean],
  ["a second save while saving does nothing", savingNow, { kind: K.Save }, savingNow],
  ["the answer of the current save makes it clean with the new file text", savingNow, { kind: K.Saved, ticket: 1, saved: "Edited." }, { phase: P.Clean, saved: "Edited.", start: BUILTIN, ticket: 1 }],
  ["the answer of an old save is ignored", savingNow, { kind: K.Saved, ticket: 0, saved: "Old." }, savingNow],
  ["a refusal of the current save fails it and keeps the text", savingNow, { kind: K.Rejected, ticket: 1, message: "too large" }, { ...failed, message: "too large" }],
  ["a refusal of an old save is ignored", savingNow, { kind: K.Rejected, ticket: 0, message: "old" }, savingNow],
  ["a late answer in another phase is ignored", dirty, { kind: K.Saved, ticket: 0, saved: "Late." }, dirty],
  ["reset asks first", cleanFile, { kind: K.AskReset }, confirming],
  ["cancelling the reset keeps a clean text clean", confirming, { kind: K.CancelReset }, cleanFile],
  ["cancelling the reset keeps an edit", { ...confirming, text: "Edit." }, { kind: K.CancelReset }, { ...dirty, saved: "Mine.", text: "Edit." }],
  ["confirming the reset starts a removing save", confirming, { kind: K.ConfirmReset }, { phase: P.Saving, saved: "Mine.", start: BUILTIN, ticket: 1, text: "Mine.", removing: true }],
  ["confirming a reset that was not asked does nothing", dirty, { kind: K.ConfirmReset }, dirty],
  ["the host text replaces a clean text", clean, { kind: K.Sync, saved: "Other.", start: BUILTIN }, initialDraft("Other.", BUILTIN)],
  ["the host text keeps an edit", dirty, { kind: K.Sync, saved: "Other.", start: BUILTIN }, { ...dirty, saved: "Other." }],
  ["the host text equal to the edit makes it clean", dirty, { kind: K.Sync, saved: "Edited.", start: BUILTIN }, initialDraft("Edited.", BUILTIN)],
  ["the host text during a save keeps the ticket and the text", savingNow, { kind: K.Sync, saved: "Other.", start: BUILTIN }, { ...savingNow, saved: "Other." }],
];

describe("the system prompt editor draft", () => {
  test.each(rows)("%s", (_name, from, event, to) => {
    expect(reduceSystemPrompt(from, event)).toEqual(to);
  });

  test("the text shown is the file, else the start, else the edit", () => {
    expect([shownText(clean), shownText(cleanFile), shownText(dirty)]).toEqual([BUILTIN, "Mine.", "Edited."]);
  });

  test.each([
    ["clean", clean, { save: false, reset: false, saving: false, confirm: false, failure: null }],
    ["dirty", dirty, { save: true, reset: false, saving: false, confirm: false, failure: null }],
    ["failed", failed, { save: true, reset: false, saving: false, confirm: false, failure: "down" }],
    ["saving", savingNow, { save: false, reset: false, saving: true, confirm: false, failure: null }],
    ["confirming", confirming, { save: false, reset: false, saving: false, confirm: true, failure: null }],
    ["a file, clean", cleanFile, { save: false, reset: true, saving: false, confirm: false, failure: null }],
  ])("what %s allows", (_name, draft, expected) => {
    expect({ save: canSave(draft), reset: canReset(draft), saving: saving(draft), confirm: confirmingReset(draft), failure: failure(draft) }).toEqual(expected);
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
