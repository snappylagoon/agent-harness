import { describe, expect, test } from "bun:test";

import {
  EmbeddingsEventKind as K,
  EmbeddingsPhase as P,
  INITIAL_EMBEDDINGS_DRAFT,
  busy,
  canSave,
  confirmText,
  currentText,
  dialogOpen,
  embeddingBusy,
  isEmbeddingOffering,
  modelOfPicker,
  pickerValue,
  progressText,
  reduceEmbeddings,
  shownModel,
} from "@agent-harness/app/features/settings/EmbeddingsModel";
import type { EmbeddingState, EmbeddingsDraft, EmbeddingsEvent } from "@agent-harness/app/features/settings/EmbeddingsModel";

const CURRENT = "demo:embed";
const picked: EmbeddingsDraft = { phase: P.Viewing, picked: "acme:vec" };
const none: EmbeddingsDraft = { phase: P.Viewing, picked: "none" };
const confirming: EmbeddingsDraft = { phase: P.Confirming, picked: "acme:vec" };
const saving: EmbeddingsDraft = { phase: P.Saving, picked: "acme:vec" };
const failed: EmbeddingsDraft = { phase: P.Failed, picked: "acme:vec", message: "down" };

type Row = readonly [name: string, from: EmbeddingsDraft, event: EmbeddingsEvent, to: EmbeddingsDraft];

const rows: readonly Row[] = [
  ["a pick", INITIAL_EMBEDDINGS_DRAFT, { kind: K.Pick, model: "acme:vec" }, picked],
  ["a pick after a failure", failed, { kind: K.Pick, model: "none" }, none],
  ["save of a model opens the dialog", picked, { kind: K.Save }, confirming],
  ["save of none needs no dialog", none, { kind: K.Save }, { phase: P.Saving, picked: "none" }],
  ["save again after a failure", failed, { kind: K.Save }, confirming],
  ["save with no pick does nothing", INITIAL_EMBEDDINGS_DRAFT, { kind: K.Save }, INITIAL_EMBEDDINGS_DRAFT],
  ["save of the model in use does nothing", { phase: P.Viewing, picked: CURRENT }, { kind: K.Save }, { phase: P.Viewing, picked: CURRENT }],
  ["cancel keeps the pick", confirming, { kind: K.Cancel }, picked],
  ["confirm starts the save", confirming, { kind: K.Confirm }, saving],
  ["saved clears the pick", saving, { kind: K.Saved }, INITIAL_EMBEDDINGS_DRAFT],
  ["rejected keeps the pick and the words", saving, { kind: K.Rejected, message: "down" }, failed],
  ["a pick while the dialog is open is ignored", confirming, { kind: K.Pick, model: "none" }, confirming],
  ["a pick while saving is ignored", saving, { kind: K.Pick, model: "none" }, saving],
  ["a second save while saving is ignored", saving, { kind: K.Save }, saving],
  ["a late confirm after cancel is ignored", picked, { kind: K.Confirm }, picked],
  ["a stale saved is ignored", picked, { kind: K.Saved }, picked],
  ["a stale rejected is ignored", confirming, { kind: K.Rejected, message: "x" }, confirming],
  ["a stale cancel while saving is ignored", saving, { kind: K.Cancel }, saving],
];

describe("reduceEmbeddings", () => {
  test.each(rows)("%s", (_name, from, event, to) => {
    expect(reduceEmbeddings(from, event, CURRENT)).toEqual(to);
  });

  test.each([
    [INITIAL_EMBEDDINGS_DRAFT, false, false, false],
    [picked, true, false, false],
    [{ phase: P.Viewing, picked: CURRENT } as EmbeddingsDraft, false, false, false],
    [confirming, false, true, false],
    [saving, false, false, true],
    [failed, true, false, false],
  ] as const)("the flags are derived from the state %#", (draft, save, dialog, working) => {
    expect([canSave(draft, CURRENT), dialogOpen(draft), busy(draft)]).toEqual([save, dialog, working]);
  });

  test("the picker shows the pick, else what the host uses; none is the empty value", () => {
    expect(shownModel(INITIAL_EMBEDDINGS_DRAFT, CURRENT)).toBe(CURRENT);
    expect(shownModel(picked, CURRENT)).toBe("acme:vec");
    expect([pickerValue("none"), pickerValue("a:b"), modelOfPicker(""), modelOfPicker("a:b")]).toEqual(["", "a:b", "none", "a:b"]);
  });
});

const state = (patch: Partial<EmbeddingState>): EmbeddingState =>
  ({ model: CURRENT, dimensions: 1024, chosen: true, maxDimensions: 2000, change: { state: "applied", reason: null }, progress: { pending: 0, givenUp: 0, embedded: 5, total: 5 }, ...patch }) as EmbeddingState;

describe("the text of the page", () => {
  test.each([
    ["none", state({ model: "none", dimensions: null, progress: null }), "None. Search uses words only."],
    ["a model", state({}), "demo:embed, 1024 values per vector"],
    ["a model without dimensions", state({ dimensions: null }), "demo:embed"],
  ])("current: %s", (_name, value, text) => {
    expect(currentText(value)).toBe(text);
  });

  test.each([
    ["none", state({ model: "none", progress: null }), null],
    ["nothing stored", state({ progress: { pending: 0, givenUp: 0, embedded: 0, total: 0 } }), null],
    ["running", state({ progress: { pending: 3, givenUp: 0, embedded: 7, total: 10 } }), "Re-embedding: 7 of 10 done, 3 waiting. Search by meaning is partial until it ends."],
    ["done", state({}), "Re-embedding done: 5 items are embedded."],
    ["given up", state({ progress: { pending: 0, givenUp: 2, embedded: 8, total: 10 } }), "Re-embedding ended: 8 of 10 done, 2 given up after repeated errors."],
  ])("progress: %s", (_name, value, text) => {
    expect(progressText(value)).toBe(text);
  });

  test("the page polls only while something waits", () => {
    expect([embeddingBusy(state({})), embeddingBusy(state({ progress: { pending: 1, givenUp: 0, embedded: 0, total: 1 } })), embeddingBusy(state({ progress: null }))]).toEqual([false, true, false]);
  });

  test("the dialog says search is words-only meanwhile and that it costs tokens", () => {
    expect(confirmText("acme:vec")).toContain("words only");
    expect(confirmText("acme:vec")).toContain("costs model tokens");
  });

  test.each([
    ["an embedding output", { output: { modalities: ["embeddings"] } }, true],
    ["a set of outputs", { output: { modalities: new Set(["embeddings"]) } }, true],
    ["a text output", { output: { modalities: ["text"] } }, false],
    ["no output", {}, false],
  ])("an offering with %s", (_name, capabilities, expected) => {
    expect(isEmbeddingOffering({ capabilities })).toBe(expected);
  });
});
