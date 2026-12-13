import { describe, expect, test } from "bun:test";

import { UI_APP_ACTIONS, UI_BADGE_METHODS, UI_CONTRACT, UI_ICONS, UI_SLOT_IDS, UI_SLOT_KINDS, UiKind as WireKind, uiEntryProblems } from "@agent-harness/protocol/wire/Ui";

import { MANIFEST_ACTIONS, isClientActionId } from "@agent-harness/app/features/chat/ClientActions";
import { DEMO_UI } from "@agent-harness/app/demo/Ui";
import { ICONS, iconFor } from "@agent-harness/app/slots/Icons";
import { SLOT_KINDS as GENERATED_KINDS, UiSlot as GeneratedSlot } from "@agent-harness/app/slots/Mirror.generated";
import { BADGE_METHODS, SLOT_KINDS, UiKind, bind, readEntry } from "@agent-harness/app/slots/Narrow";
import { APP_CONTRACT } from "@agent-harness/app/slots/Slots";

// The manifest as the app reads it (docs/specs/UI_SLOTS.md): the mirrors of the contract's tables, the defensive narrowing of an entry, and the
// substitution of `${...}`. The screens that show the entries are in SlotsUi.tsx and ManifestUi.tsx.

describe("the app's mirrors of the contract", () => {
  test.each([
    ["icons", Object.keys(ICONS), [...UI_ICONS]],
    ["slots", Object.values(GeneratedSlot), [...UI_SLOT_IDS]],
    ["kinds", Object.values(UiKind), Object.values(WireKind)],
    ["app actions", [...MANIFEST_ACTIONS], [...UI_APP_ACTIONS]],
    ["badge methods", [...BADGE_METHODS], [...UI_BADGE_METHODS]],
  ])("%s", (_name, mine, theirs) => {
    expect([...mine].sort()).toEqual([...theirs].sort());
  });

  test("the kinds of each slot, and the contract", () => {
    expect(GENERATED_KINDS).toEqual(UI_SLOT_KINDS);
    expect(SLOT_KINDS).toEqual(UI_SLOT_KINDS);
    expect(APP_CONTRACT).toBe(UI_CONTRACT);
  });

  test("every app action a manifest may name is one the app can perform", () => {
    for (const id of MANIFEST_ACTIONS) {
      expect(isClientActionId(id)).toBe(true);
    }
  });

  test("an icon outside the set gets the default one", () => {
    expect(iconFor("skull")).toBe(iconFor(undefined));
    expect(iconFor("pin")).toBe(ICONS.pin);
  });
});

describe("the demo's entries", () => {
  test.each(DEMO_UI.map((view) => [view.id, view] as const))("%s passes the host's validator and the app's reading", (_id, view) => {
    expect(uiEntryProblems(view.entry)).toEqual([]);
    expect(readEntry(view.entry)).not.toBeNull();
  });
});

describe("reading an entry", () => {
  const button = { slot: "chat.turn.assistant.actions", order: 1, kind: "button", label: "Pin", action: { type: "app", id: "open_memory" } };
  const quiet = (entry: unknown): { entry: ReturnType<typeof readEntry>; warnings: string[] } => {
    const warnings: string[] = [];
    return { entry: readEntry(entry, (message) => warnings.push(message)), warnings };
  };

  test("a good entry is read, with nothing said", () => {
    const { entry, warnings } = quiet(button);
    expect(entry).toMatchObject({ kind: "button", label: "Pin", action: { type: "app", id: "open_memory", args: {} } });
    expect(warnings).toEqual([]);
  });

  test.each<[string, unknown]>([
    ["not an object", "button"],
    ["an array", [button]],
    ["an unknown slot", { ...button, slot: "composer.banner" }],
    ["a kind the slot does not take", { ...button, slot: "app.nav.item" }],
    ["an unknown kind", { ...button, kind: "iframe" }],
    ["an order that is not a number", { ...button, order: "1" }],
    ["a tool renderer with no key", { slot: "chat.turn.part.tool", order: 1, kind: "markdown", text: "x" }],
    ["a button with no label", { ...button, label: undefined }],
    ["an action off the list", { ...button, action: { type: "app", id: "delete_session" } }],
    ["a command name that is not one", { ...button, action: { type: "command", name: "Do It" } }],
    ["arguments that are not text", { ...button, action: { type: "app", id: "open_memory", args: { a: 1 } } }],
    ["a javascript address", { slot: "app.nav.item", order: 1, kind: "link", label: "x", url: "javascript:alert(1)" }],
    ["an http address", { slot: "app.nav.item", order: 1, kind: "link", label: "x", url: "http://example.com" }],
    ["a link with a url and a route", { slot: "app.nav.item", order: 1, kind: "link", label: "x", url: "https://example.com", route: "/a" }],
    ["a route that is not an app path", { slot: "app.nav.item", order: 1, kind: "link", label: "x", route: "https://example.com" }],
    ["a badge that calls a method off the list", { slot: "chat.header.actions", order: 1, kind: "badge", label: "x", source: { method: "sessions.delete" }, reduce: "count" }],
    ["a panel with no readable block", { slot: "settings.tab", order: 1, kind: "panel", title: "x", blocks: [{ kind: "iframe" }] }],
    ["a condition it cannot read", { ...button, when: { sometimes: true } }],
    ["a form that is an entry of its own", { slot: "settings.tab", order: 1, kind: "form" }],
  ])("%s is skipped with one warning", (_name, entry) => {
    const { entry: read, warnings } = quiet(entry);
    expect(read).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  test("an https address is kept, normalised", () => {
    expect(quiet({ slot: "app.nav.item", order: 1, kind: "link", label: "x", url: "https://example.com" }).entry).toMatchObject({ url: "https://example.com/" });
  });
});

describe("bindings", () => {
  const given = { sessionId: "s1", sessionType: "chat", turnId: "t1", turnState: "final_answer", toolName: "lookup", input: { query: "cats", nested: { n: 2 } }, output: '{"found":3,"items":["a"]}' };

  test.each([
    ["the session", "${session.id} ${session.type}", "s1 chat"],
    ["the turn", "${turn.id} ${turn.state}", "t1 final_answer"],
    ["the tool", "${tool.name}", "lookup"],
    ["an input by path", "${tool.input.query} ${tool.input.nested.n}", "cats 2"],
    ["an output that is JSON text, by path", "${tool.output.found}", "3"],
    ["a whole output", "${tool.output}", '{"found":3,"items":["a"]}'],
    ["a path that is missing", "[${tool.input.nope}]", "[]"],
    ["a name the slot does not offer", "[${secret.key}]", "[]"],
    ["text with no binding", "plain $ {x}", "plain $ {x}"],
    ["markup stays text", "<b>${tool.input.query}</b>", "<b>cats</b>"],
  ])("%s", (_name, template, expected) => {
    expect(bind(template, given)).toBe(expected);
  });

  test("an output that is not JSON is the text itself", () => {
    expect(bind("${tool.output}", { output: "found 2 notes" })).toBe("found 2 notes");
    expect(bind("${tool.output.x}", { output: "found 2 notes" })).toBe("");
  });
});
