import { describe, expect, test } from "bun:test";

import { CLOSED, DialogEvent, DialogPhase, isEditable, reduceRowDialog } from "@agent-harness/app/features/models/RowDialog";
import type { RowDialogEvent, RowDialogState, RowTarget } from "@agent-harness/app/features/models/RowDialog";
import type { CatalogueRow } from "@agent-harness/app/features/models/Catalogue";

// The lifecycle of the Models tab's dialog: every phase against every event that matters, and the events that must change nothing.

const target: RowTarget = { kind: "model", id: "acme/swift" };
const other: RowTarget = { kind: "provider", id: "local" };
const viewing: RowDialogState = { phase: DialogPhase.Viewing, target };
const clean: RowDialogState = { phase: DialogPhase.Editing, target, dirty: false };
const dirty: RowDialogState = { phase: DialogPhase.Editing, target, dirty: true };
const discarding: RowDialogState = { phase: DialogPhase.Discarding, target };
const saving: RowDialogState = { phase: DialogPhase.Saving, target };
const failed: RowDialogState = { phase: DialogPhase.Failed, target, message: "no" };

const E = DialogEvent;

describe("reduceRowDialog", () => {
  test.each<[string, RowDialogState, RowDialogEvent, RowDialogState]>([
    ["closed + view", CLOSED, { type: E.View, target }, viewing],
    ["closed + edit", CLOSED, { type: E.Edit, target }, clean],
    ["viewing + edit", viewing, { type: E.Edit, target }, clean],
    ["viewing + view of another row", viewing, { type: E.View, target: other }, { phase: DialogPhase.Viewing, target: other }],
    ["viewing + close", viewing, { type: E.Close }, CLOSED],
    ["editing + dirty", clean, { type: E.Dirty, dirty: true }, dirty],
    ["editing + clean again", dirty, { type: E.Dirty, dirty: false }, clean],
    ["clean editing + close", clean, { type: E.Close }, CLOSED],
    ["dirty editing + close", dirty, { type: E.Close }, discarding],
    ["editing + save", dirty, { type: E.Save }, saving],
    ["discarding + discard", discarding, { type: E.Discard }, CLOSED],
    ["discarding + keep", discarding, { type: E.Keep }, dirty],
    ["saving + saved", saving, { type: E.Saved }, CLOSED],
    ["saving + failed", saving, { type: E.Failed, message: "no" }, failed],
    ["failed + save (retry)", failed, { type: E.Save }, saving],
    ["failed + close asks, the form holds the input", failed, { type: E.Close }, discarding],
  ])("%s", (_name, from, event, to) => {
    expect(reduceRowDialog(from, event)).toEqual(to);
  });

  test.each<[string, RowDialogState, RowDialogEvent]>([
    ["a close while saving", saving, { type: E.Close }],
    ["a late saved after closing", CLOSED, { type: E.Saved }],
    ["a late failure after closing", CLOSED, { type: E.Failed, message: "x" }],
    ["a dirty flag while viewing", viewing, { type: E.Dirty, dirty: true }],
    ["a dirty flag while saving", saving, { type: E.Dirty, dirty: false }],
    ["opening another row while editing", dirty, { type: E.Edit, target: other }],
    ["opening another row while discarding", discarding, { type: E.View, target: other }],
    ["a save while closed", CLOSED, { type: E.Save }],
    ["a keep with nothing to keep", viewing, { type: E.Keep }],
  ])("%s changes nothing", (_name, from, event) => {
    expect(reduceRowDialog(from, event)).toBe(from);
  });
});

describe("isEditable", () => {
  test.each([
    ["shipped", true],
    ["user", true],
    ["patched", true],
    ["bundle:acme", false],
    ["project", false],
  ])("a row of origin %s: %p", (origin, editable) => {
    expect(isEditable({ origin } as CatalogueRow)).toBe(editable);
  });
});
