import { describe, expect, test } from "bun:test";

import {
  EditEventType,
  EditKind,
  NO_EDIT,
  PendingEventType,
  PhaseKind,
  controlsOf,
  enterActionOf,
  phaseOf,
  reduceEdit,
  reducePending,
  textAfterEnd,
} from "@agent-harness/app/features/chat/ComposerState";
import type { ComposerEdit, Controls, EnterAction, Pending, Phase } from "@agent-harness/app/features/chat/ComposerState";

// The composer's state machine (docs/specs/CHAT_COMPOSER_PLAN.md, 2.3): the phase from the facts, what each phase shows, what Enter does,
// and the edit of a queued message with the draft it stashes.

const EDITING: ComposerEdit<string> = { kind: EditKind.Editing, requestId: "r", leaseId: "l", stash: "my draft" };

describe("composer state", () => {
  test.each<[boolean, boolean, Pending, ComposerEdit<unknown>, Phase]>([
    [false, false, null, NO_EDIT, "idle"],
    [false, true, null, NO_EDIT, "drafting"],
    [true, false, null, NO_EDIT, "running"],
    [true, true, null, NO_EDIT, "runningDrafting"],
    [false, false, "send", NO_EDIT, "sending"],
    [true, false, "queue", NO_EDIT, "queueing"],
    [true, true, "send", NO_EDIT, "sending"],
    [false, true, "command", NO_EDIT, "commanding"],
    [true, true, "command", NO_EDIT, "commanding"],
    [false, true, null, EDITING, "editing"],
    [true, true, null, EDITING, "editing"],
    [false, false, null, EDITING, "editingEmpty"],
    [true, true, "save", EDITING, "saving"],
  ])("running %p, draft %p, pending %p, edit %j is %s", (running, hasDraft, pending, edit, phase) => {
    expect(phaseOf(running, hasDraft, pending, edit)).toBe(phase);
  });

  const none = { send: "hidden", queue: "hidden", save: "hidden", cancelEdit: "hidden", stop: false } as const;
  test.each<[Phase, boolean, Partial<Controls>, EnterAction]>([
    ["idle", false, { send: "disabled" }, "none"],
    ["drafting", false, { send: "enabled" }, "send"],
    ["sending", false, { send: "disabled" }, "none"],
    ["running", true, { stop: true }, "none"],
    ["runningDrafting", true, { queue: "enabled", stop: true }, "queue"],
    ["queueing", true, { queue: "disabled", stop: true }, "none"],
    ["commanding", false, { send: "disabled" }, "none"],
    ["commanding", true, { queue: "disabled", stop: true }, "none"],
    ["editing", false, { save: "enabled", cancelEdit: "enabled" }, "save"],
    ["editing", true, { save: "enabled", cancelEdit: "enabled", stop: true }, "save"],
    ["editingEmpty", true, { save: "disabled", cancelEdit: "enabled", stop: true }, "none"],
    ["saving", false, { save: "disabled", cancelEdit: "disabled" }, "none"],
  ])("%s (running %p) shows %j, and Enter does %s", (phase, running, shown, enter) => {
    expect(controlsOf(phase, running)).toEqual({ ...none, ...shown });
    expect(enterActionOf(phase)).toBe(enter);
  });

  test("every phase has controls (the switch is exhaustive)", () => {
    for (const phase of Object.values(PhaseKind)) {
      expect(controlsOf(phase)).toBeDefined();
    }
  });

  test.each<[Pending, Parameters<typeof reducePending>[1], Pending]>([
    [null, { type: PendingEventType.Begin, running: false }, "send"],
    [null, { type: PendingEventType.Begin, running: true }, "queue"],
    [null, { type: PendingEventType.BeginSave }, "save"],
    [null, { type: PendingEventType.BeginCommand }, "command"],
    ["command", { type: PendingEventType.Begin, running: false }, "command"], // a command in flight cannot double-fire
    ["send", { type: PendingEventType.BeginCommand }, "send"],
    ["command", { type: PendingEventType.Answered }, null],
    ["send", { type: PendingEventType.Begin, running: true }, "send"], // never over a send in flight
    ["save", { type: PendingEventType.BeginSave }, "save"],
    ["send", { type: PendingEventType.Answered }, null],
    ["queue", { type: PendingEventType.Failed }, null],
    ["save", { type: PendingEventType.Failed }, null],
  ])("%p after %j is %p", (pending, event, next) => {
    expect(reducePending(pending, event)).toBe(next);
  });

  test("a turn that ends while a draft waits goes back to Drafting, and the message is not sent", () => {
    expect(phaseOf(true, true, null)).toBe("runningDrafting");
    expect(phaseOf(false, true, null)).toBe("drafting");
  });
});

describe("the edit of a queued message", () => {
  const request = { type: EditEventType.Request, requestId: "r" } as const;
  const BEGINNING: ComposerEdit<string> = { kind: EditKind.Beginning, requestId: "r" };
  const begin = { type: EditEventType.Begin, requestId: "r", leaseId: "l", stash: "my draft" } as const;
  test.each<[string, ComposerEdit<string>, Parameters<typeof reduceEdit<string>>[1], ComposerEdit<string>]>([
    ["request from none", NO_EDIT, request, BEGINNING],
    ["a second request while beginning is ignored", BEGINNING, { ...request, requestId: "other" }, BEGINNING],
    ["a request while editing is ignored", EDITING, request, EDITING],
    ["begin after the request", BEGINNING, begin, EDITING],
    ["begin nobody asked for is ignored", NO_EDIT, begin, NO_EDIT],
    ["begin for another message is ignored", BEGINNING, { ...begin, requestId: "other" }, BEGINNING],
    ["begin while editing is ignored", EDITING, { ...begin, requestId: "other" }, EDITING],
    ["refused ends the beginning", BEGINNING, { type: EditEventType.Refused }, NO_EDIT],
    ["refused while editing is ignored", EDITING, { type: EditEventType.Refused }, EDITING],
    ["lost while beginning is ignored", BEGINNING, { type: EditEventType.Lost }, BEGINNING],
    ["saved ends it", EDITING, { type: EditEventType.Saved }, NO_EDIT],
    ["cancelled ends it", EDITING, { type: EditEventType.Cancelled }, NO_EDIT],
    ["lost ends it", EDITING, { type: EditEventType.Lost }, NO_EDIT],
    ["saved with none stays none", NO_EDIT, { type: EditEventType.Saved }, NO_EDIT],
  ])("%s", (_name, edit, event, next) => {
    expect(reduceEdit(edit, event)).toEqual(next);
  });

  test.each([
    [EditEventType.Saved, "edited", "my draft", "my draft"],
    [EditEventType.Cancelled, "edited", "my draft", "my draft"],
    [EditEventType.Lost, "edited", "my draft", "edited\n\nmy draft"],
    [EditEventType.Lost, "edited", "  ", "edited"],
  ] as const)("%s: edited %j, stash %j gives the box %j", (end, edited, stash, text) => {
    expect(textAfterEnd(end, edited, stash)).toBe(text);
  });
});
