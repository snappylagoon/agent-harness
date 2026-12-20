import { describe, expect, test } from "bun:test";

import { UI_CONTRACT, UI_ICONS, UI_LIMITS, UI_SLOT_BINDINGS, UI_SLOT_CARDINALITY, UI_SLOT_IDS, UI_SLOT_KINDS, UI_SLOT_SINCE, uiEntryProblems, uiSlotCatalog, uiUnknownSlotProblem, type UiSlotScope } from "@agent-harness/protocol/wire/Ui";


const button = { slot: "chat.turn.assistant.actions", order: 10, kind: "button", label: "Pin", icon: "pin", action: { type: "command", name: "pin", args: { turn: "${turn.id}" } } };
const link = { slot: "app.nav.item", order: 70, kind: "link", label: "Docs", icon: "book-open", url: "https://example.com/docs" };
const panel = { slot: "settings.tab", order: 5, kind: "panel", title: "Acme", blocks: [{ kind: "key_value", rows: [{ label: "Plan", value: "Team" }] }, { kind: "markdown", text: "Hello" }] };

const mod = { kind: "module", title: "Mine", entry: "module.js", requires: { contract: 5 } };

const GOOD: readonly (readonly [string, unknown])[] = [
  ["a nav link", link],
  ["a nav link to an app route", { slot: "app.nav.item", order: 1, kind: "link", label: "Plans", route: "/sessions/all" }],
  ["a nav panel", { slot: "app.nav.item", order: 80, kind: "panel", title: "Acme", icon: "puzzle", blocks: [{ kind: "markdown", text: "hi" }] }],
  ["an assistant action that runs a command", button],
  ["a user action that opens an app screen", { slot: "chat.turn.user.actions", order: 1, kind: "button", label: "Memory", action: { type: "app", id: "open_memory" } }],
  ["a header badge", { slot: "chat.header.actions", order: 1, kind: "badge", label: "Tools", source: { method: "tools.list" }, reduce: "count" }],
  ["a tool result renderer", { slot: "chat.turn.part.tool", key: "shell", order: 1, kind: "key_value", rows: [{ label: "Exit", value: "${tool.output.exit_code}" }] }],
  ["a tool table", { slot: "chat.turn.part.tool", key: "shell", order: 2, kind: "table", columns: ["a"], rows: [["${tool.input.command}"]] }],
  ["a settings tab", panel],
  ["a form in a panel", { slot: "settings.tab", order: 6, kind: "panel", title: "Go", blocks: [{ kind: "form", fields: [{ name: "mode", label: "Mode", type: "enum", choices: ["a", "b"] }], submit: { label: "Go", action: { type: "app", id: "open_search" } } }] }],
  ["a thread banner with a link", { slot: "chat.thread.before", order: 1, kind: "link", label: "Plan", route: "/sessions/${session.id}" }],
  ["a thread footer with a command button", { slot: "chat.thread.after", order: 1, kind: "button", label: "Summarise", action: { type: "command", name: "summarise" } }],
  ["an empty-chat note", { slot: "chat.thread.empty", order: 1, kind: "markdown", text: "Try asking about **plans**" }],
  ["a side panel", { slot: "chat.aside", order: 1, kind: "panel", title: "Notes", blocks: [{ kind: "markdown", text: "x" }] }],
  ["a note before a turn", { slot: "chat.turn.before", order: 1, kind: "markdown", text: "Turn ${turn.id}" }],
  ["a table after a user message", { slot: "chat.turn.user.message.after", order: 1, kind: "table", columns: ["a"], rows: [["b"]] }],
  ["a button after an assistant message", { slot: "chat.turn.assistant.message.after", order: 1, kind: "button", label: "Share", action: { type: "command", name: "share", args: { turn: "${turn.id}" } } }],
  ["a section of the turn's options", { slot: "chat.turn.panel", order: 1, kind: "key_value", rows: [{ label: "State", value: "${turn.state}" }] }],
  ["a chat.turn.history note", { slot: "chat.turn.history", order: 1, kind: "markdown", text: "x" }],
  ["a state chip", { slot: "chat.turn.state.badge", order: 1, kind: "badge", label: "Skills", source: { method: "skills.list" }, reduce: "count" }],
  ["a note after the reasoning", { slot: "chat.turn.part.reasoning", order: 1, kind: "markdown", text: "x" }],
  ["a note in the composer's context menu", { slot: "chat.composer.context_menu", order: 1, kind: "markdown", text: "Session ${session.id}" }],
  ["a right sidebar panel", { slot: "app.sidebar.right", order: 1, kind: "panel", title: "Files", blocks: [{ kind: "list", source: { method: "files.tree", params: { session: "${session.id}" }, refresh: "on_change" }, title_field: "name" }] }],
  ["a pane panel for the dock", { slot: "app.pane", order: 1, kind: "panel", title: "Notes", icon: "pin", blocks: [{ kind: "markdown", text: "x" }] }],
  ["a pane module for the dock", { slot: "app.pane", order: 1, kind: "module", title: "Notes", icon: "pin", entry: "module.js", requires: { contract: 7 } }],
  ...["chat", "terminal", "browser", "tasks"].map((kind): [string, unknown] => [`a pane module that replaces the ${kind} pane`, { slot: "app.pane", order: 1, kind: "module", title: "Mine", entry: "module.js", replaces: kind, requires: { contract: 8 } }]),
  ["a floating panel with a position and a width", { slot: "app.floating", order: 1, kind: "panel", title: "Pomodoro", default_position: { x: 40, y: 80 }, width: 240, blocks: [{ kind: "stat", label: "Left", value: "25:00" }] }],
  ["a floating panel with no position", { slot: "app.floating", order: 2, kind: "panel", title: "Timer", blocks: [{ kind: "markdown", text: "x" }] }],
  ["a composer panel with a form and a priority", { slot: "chat.composer", order: 1, priority: -1, replaces: "app/composer", kind: "panel", title: "Mine", blocks: [{ kind: "form", fields: [{ name: "text", label: "Text", type: "string" }], submit: { label: "Send", action: { type: "command", name: "ask", params: { text: "x", n: 2, deep: true } } } }] }],
  ["a palette command with a shortcut", { slot: "app.palette.item", order: 1, kind: "command", title: "Open plans", icon: "list", shortcut: "mod+shift+p", action: { type: "navigate", to: "/sessions/all" } }],
  ["a command in the nav placed at the end", { slot: "app.nav.item", order: 1, kind: "command", title: "Plans", place: "end", action: { type: "navigate", to: "/x/acme/plans" } }],
  ["a screen with two sections", { slot: "app.nav.item", order: 1, kind: "screen", title: "Plans", layout: "columns", sections: [{ title: "Chats", blocks: [{ kind: "table", columns: ["Title"], fields: ["title"], source: { method: "sessions.list", refresh: 30 } }] }, { blocks: [{ kind: "markdown", text: "x" }, { kind: "tabs", tabs: [{ title: "A", blocks: [{ kind: "stat", label: "Tools", source: { method: "tools.list" }, reduce: "count" }] }] }] }] }],
  ["a screen with a command button", { slot: "app.nav.item", order: 2, kind: "screen", title: "Run", layout: "stack", sections: [{ blocks: [{ kind: "form", fields: [{ name: "a", label: "A", type: "string" }], submit: { label: "Go", action: { type: "command", name: "go" } } }] }] }],
  ["a settings screen with tabs", { slot: "settings.tab", order: 1, kind: "screen", title: "X", layout: "tabs", sections: [{ title: "One", blocks: [{ kind: "list", items: [{ title: "a", route: "/x/acme/a" }] }] }] }],
  ["a hidden entry that hides a built-in nav item", { slot: "app.nav.item", order: 1, kind: "link", label: "x", route: "/a", hidden: true, replaces: "app/memory" }],
  ["a key_value fed by a source", { slot: "chat.thread.before", order: 1, kind: "key_value", source: { method: "projects.list" }, label_field: "name", value_field: "id" }],
  ["a condition", { ...button, when: { all: [{ session_type: "chat" }, { not: { route: "memory" } }] } }],
  ["a scope and contract", { ...button, requires: { contract: 1, scope: ["turns:run"] } }],
  ...["app.nav.item", "settings.tab", "app.sidebar.right", "app.floating", "chat.composer", "chat.aside"].map((slot): [string, unknown] => [`a module in ${slot}`, { ...mod, slot, order: 1 }]),
  ["a floating module with a position, a css file and an export", { ...mod, slot: "app.floating", order: 1, css: "ui/module.css", export: "Pomodoro", default_position: { x: 1, y: 2 }, width: 240 }],
];

const paneModule = { slot: "app.pane", order: 1, kind: "module", title: "Mine", entry: "module.js", replaces: "browser", requires: { contract: 8 } };

const BAD: readonly (readonly [string, unknown, RegExp])[] = [
  ["a module in a slot around a turn", { ...mod, slot: "chat.turn.before", order: 1 }, /does not take kind/],
  ["a module entry that climbs out of the folder", { ...mod, slot: "app.floating", order: 1, entry: "../x.js" }, /inside the plugin folder/],
  ["a module entry with a leading slash", { ...mod, slot: "app.floating", order: 1, entry: "/x.js" }, /entry/],
  ["a module entry that is not .js", { ...mod, slot: "app.floating", order: 1, entry: "module.ts" }, /entry/],
  ["a module css that is not .css", { ...mod, slot: "app.floating", order: 1, css: "module.js" }, /css/],
  ["a module without requires.contract 5", { ...mod, slot: "app.floating", order: 1, requires: { contract: 4 } }, /requires.contract 5/],
  ["a module with blocks", { ...mod, slot: "app.floating", order: 1, blocks: [{ kind: "markdown", text: "x" }] }, /blocks|Unrecognized/i],
  ["a module with a position outside the floating slot", { ...mod, slot: "app.sidebar.right", order: 1, width: 300 }, /default_position/],
  ["an unknown slot", { ...button, slot: "composer.banner" }, /slot/],
  ["a kind the slot does not take", { ...button, slot: "app.nav.item" }, /does not take kind/],
  ["an unknown kind", { ...button, kind: "iframe" }, /kind/],
  ["a field that is not in the manifest", { ...button, onclick: "x" }, /onclick|Unrecognized/i],
  ["a tool slot with no key", { slot: "chat.turn.part.tool", order: 1, kind: "markdown", text: "x" }, /needs a key/],
  ["a key on a slot that takes none", { ...button, key: "shell" }, /takes no key/],
  ["an order below zero", { ...button, order: -1 }, /order/],
  ["an order that is not a whole number", { ...button, order: 1.5 }, /order/],
  ["an icon that is not in the set", { ...button, icon: "skull" }, /icon/],
  ["a link with a url and a route", { ...link, route: "/x" }, /route or a url/],
  ["a link with neither", { slot: "app.nav.item", order: 1, kind: "link", label: "x" }, /route or a url/],
  ["a url that is not https", { ...link, url: "http://example.com" }, /url/],
  ["a javascript url", { ...link, url: "javascript:alert(1)" }, /url/],
  ["a route that climbs", { slot: "app.nav.item", order: 1, kind: "link", label: "x", route: "/a/../b" }, /route/],
  ["a url with a binding", { ...link, url: "https://example.com/${session.id}" }, /binding|url/],
  ["a binding the slot does not offer", { ...button, label: "${tool.name}" }, /not a binding/],
  ["a route that takes a tool-produced value", { slot: "app.nav.item", order: 1, kind: "link", label: "x", route: "/a/${tool.input.x}" }, /binding|route/],
  ["a command action where there is no session", { slot: "settings.tab", order: 1, kind: "panel", title: "x", blocks: [{ kind: "form", fields: [{ name: "a", label: "A", type: "string" }], submit: { label: "Go", action: { type: "command", name: "x" } } }] }, /no session/],
  ["an app action off the list", { ...button, action: { type: "app", id: "delete_session" } }, /id/],
  ["a command name with a space", { ...button, action: { type: "command", name: "do it" } }, /name/],
  ["a badge that calls a method off the list", { slot: "chat.header.actions", order: 1, kind: "badge", label: "x", source: { method: "sessions.delete" }, reduce: "count" }, /method/],
  ["an enum field with no choices", { slot: "settings.tab", order: 1, kind: "panel", title: "x", blocks: [{ kind: "form", fields: [{ name: "a", label: "A", type: "enum" }], submit: { label: "Go", action: { type: "app", id: "open_search" } } }] }, /choices/],
  ["a condition that names nothing", { ...button, when: {} }, /at least one/],
  ["a condition nested too deep", { ...button, when: { not: { not: { not: { not: { route: "x" } } } } } }, /nests/],
  ["a table with too many columns", { slot: "chat.turn.part.tool", key: "t", order: 1, kind: "table", columns: Array.from({ length: UI_LIMITS.columns + 1 }, () => "c"), rows: [] }, /columns/],
  ["text over the limit", { slot: "chat.turn.part.tool", key: "t", order: 1, kind: "markdown", text: "x".repeat(UI_LIMITS.text + 1) }, /text/],
  ["a label that is empty", { ...button, label: "" }, /label/],
  ["a panel with no blocks", { ...panel, blocks: [] }, /blocks/],
  ["a button on the state chip slot", { slot: "chat.turn.state.badge", order: 1, kind: "button", label: "x", action: { type: "app", id: "open_search" } }, /does not take kind/],
  ["a panel around a turn", { slot: "chat.turn.before", order: 1, kind: "panel", title: "x", blocks: [{ kind: "markdown", text: "x" }] }, /does not take kind/],
  ["a link inside a turn", { slot: "chat.turn.after", order: 1, kind: "link", label: "x", url: "https://example.com" }, /does not take kind/],
  ["a tool binding on a turn slot", { slot: "chat.turn.before", order: 1, kind: "markdown", text: "${tool.name}" }, /not a binding/],
  ["a turn binding on a thread slot", { slot: "chat.thread.before", order: 1, kind: "markdown", text: "${turn.id}" }, /not a binding/],
  ["a key on a turn slot", { slot: "chat.turn.before", key: "x", order: 1, kind: "markdown", text: "x" }, /takes no key/],
  ["a method outside the data allowlist, naming it", { slot: "chat.thread.before", order: 1, kind: "table", columns: ["a"], fields: ["a"], source: { method: "sessions.delete" } }, /method "sessions.delete" is not a data method \(allowed: .*files\.tree/],
  ["a source with a refresh under 5 seconds", { slot: "chat.thread.before", order: 1, kind: "panel", title: "x", blocks: [{ kind: "stat", label: "x", source: { method: "tools.list", refresh: 2 }, reduce: "count" }] }, /refresh/],
  ["a table with a source and no fields", { slot: "chat.thread.before", order: 1, kind: "table", columns: ["a"], source: { method: "tools.list" } }, /fields/],
  ["a table with rows and a source", { slot: "chat.thread.before", order: 1, kind: "table", columns: ["a"], rows: [], fields: ["a"], source: { method: "tools.list" } }, /rows. or a .source/],
  ["a stat with a field and a reduce", { slot: "chat.thread.before", order: 1, kind: "panel", title: "x", blocks: [{ kind: "stat", label: "x", source: { method: "tools.list" }, field: "a", reduce: "count" }] }, /stat/],
  ["a list mapping with no source", { slot: "chat.thread.before", order: 1, kind: "panel", title: "x", blocks: [{ kind: "list", items: [{ title: "a" }], title_field: "a" }] }, /list/],
  ["tabs inside tabs", { slot: "chat.thread.before", order: 1, kind: "panel", title: "x", blocks: [{ kind: "tabs", tabs: [{ title: "a", blocks: [{ kind: "tabs", tabs: [] }] }] }] }, /./],
  ["a screen with tabs layout and an untitled section", { slot: "app.nav.item", order: 1, kind: "screen", title: "x", layout: "tabs", sections: [{ blocks: [{ kind: "markdown", text: "x" }] }] }, /titles every section/],
  ["a screen in a slot that does not take it", { slot: "chat.aside", order: 1, kind: "screen", title: "x", layout: "stack", sections: [{ blocks: [{ kind: "markdown", text: "x" }] }] }, /does not take kind/],
  ["a navigate that climbs", { ...button, action: { type: "navigate", to: "/a/../b" } }, /no `..`/],
  ["a navigate that is not a path", { ...button, action: { type: "navigate", to: "https://example.com" } }, /to/],
  ["a command param that is an object", { ...button, action: { type: "command", name: "x", params: { a: { b: 1 } } } }, /params/],
  ["a hidden entry with no replaces", { slot: "app.nav.item", order: 1, kind: "link", label: "x", route: "/a", hidden: true }, /needs `replaces`/],
  ["a hidden entry with a place", { slot: "app.nav.item", order: 1, kind: "link", label: "x", route: "/a", hidden: true, replaces: "app/memory", place: "end" }, /no `place`/],
  ["a place outside the nav", { ...button, place: "end" }, /`place` is for/],
  ["a replaces in a slot that is not replaceable", { ...button, replaces: "app/copy" }, /not replaceable/],
  ["a pane replaces of an unknown kind", { ...paneModule, replaces: "plugin" }, /names a pane kind: chat, terminal, browser, tasks/],
  ["a pane replaces written as a built-in id", { ...paneModule, replaces: "app/browser" }, /names a pane kind/],
  ["a pane replaces below contract 8", { ...paneModule, requires: { contract: 7 } }, /needs requires.contract 8/],
  ["a hidden pane that replaces", { ...paneModule, hidden: true }, /cannot be `hidden`/],
  ["a pane kind as the replaces of a nav item", { slot: "app.nav.item", order: 1, kind: "link", label: "x", route: "/a", replaces: "browser" }, /as `app\/<name>`/],
  ["a replaces of a protected surface", { slot: "chat.composer", order: 1, kind: "panel", title: "x", replaces: "app/send", blocks: [{ kind: "markdown", text: "x" }] }, /protected surface/],
  ["a built-in id that is not app/<name>", { slot: "app.nav.item", order: 1, kind: "link", label: "x", route: "/a", after: "memory" }, /after/],
  ["a position outside the floating slot", { slot: "chat.composer", order: 1, kind: "panel", title: "x", default_position: { x: 1, y: 1 }, blocks: [{ kind: "markdown", text: "x" }] }, /default_position/],
  ["a link in the pane slot", { slot: "app.pane", order: 1, kind: "link", label: "x", route: "/a" }, /does not take kind/],
  ["a button in the pane slot", { ...button, slot: "app.pane" }, /does not take kind/],
  ["a markdown in the floating slot", { slot: "app.floating", order: 1, kind: "markdown", text: "x" }, /does not take kind/],
  ["a command in the composer slot", { slot: "chat.composer", order: 1, kind: "command", title: "x", action: { type: "app", id: "open_search" } }, /does not take kind/],
  ["a command action in the floating slot", { slot: "app.floating", order: 1, kind: "panel", title: "x", blocks: [{ kind: "form", fields: [{ name: "a", label: "A", type: "string" }], submit: { label: "Go", action: { type: "command", name: "x" } } }] }, /no session/],
  ["a shortcut that is not lower case keys", { slot: "app.palette.item", order: 1, kind: "command", title: "x", shortcut: "Cmd+K", action: { type: "app", id: "open_search" } }, /shortcut/],
  ["something that is not an object", "button", /./],
];

describe("a manifest entry", () => {
  test.each(GOOD)("is accepted: %s", (_name, entry) => {
    expect(uiEntryProblems(entry)).toEqual([]);
  });

  test.each(BAD)("is refused: %s", (_name, entry, pattern) => {
    const problems = uiEntryProblems(entry);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toMatch(pattern);
  });
});

describe("the tables", () => {
  test("every slot takes at least one kind and the icon set has no duplicate", () => {
    for (const slot of UI_SLOT_IDS) {
      expect(UI_SLOT_KINDS[slot].length).toBeGreaterThan(0);
    }
    expect(new Set(UI_ICONS).size).toBe(UI_ICONS.length);
  });

  test("the contract served is 9 and existing module slots still accept contract 5", () => {
    expect(UI_CONTRACT).toBe(9);
    for (const contract of [5, 6, 7, 8, 9]) {
      expect(uiEntryProblems({ ...mod, slot: "app.floating", order: 1, requires: { contract } })).toEqual([]);
    }
    expect(uiEntryProblems({ ...mod, slot: "app.floating", order: 1, requires: { contract: 4 } }).join()).toContain("requires.contract 5");
  });

  test.each([8, 9])("a composer panel module at contract %s", (contract) => {
    const problems = uiEntryProblems({ ...mod, slot: "chat.composer.context_menu", order: 1, requires: { contract } });
    expect(problems.length === 0).toBe(contract >= 9);
  });

  test("a slot is known to every table, and none is newer than the contract served", () => {
    expect(Object.keys(UI_SLOT_SINCE).sort()).toEqual([...UI_SLOT_IDS].sort());
    expect(Object.keys(UI_SLOT_BINDINGS).sort()).toEqual([...UI_SLOT_IDS].sort());
    expect(UI_SLOT_SINCE["app.pane"]).toBe(7);
    for (const slot of UI_SLOT_IDS) {
      expect(UI_SLOT_SINCE[slot]).toBeLessThanOrEqual(UI_CONTRACT);
    }
  });
});

describe("the slot catalogue", () => {
  const rows = uiSlotCatalog();

  test("it has one row per slot, built from the tables", () => {
    expect(rows.map((row) => row.id)).toEqual([...UI_SLOT_IDS]);
    const nav = rows.find((row) => row.id === "app.nav.item");
    expect(nav).toMatchObject({ since: 1, kinds: ["link", "panel", "screen", "command", "module"], bindings: [], cardinality: "many", scope: "app", replaceable: true });
  });

  test.each<[string, UiSlotScope]>([
    ["app.nav.item", "app"],
    ["settings.tab", "settings"],
    ["chat.aside", "chat"],
    ["chat.turn.part.tool", "chat"],
  ])("the scope of %s is %s", (id, scope) => {
    expect(rows.find((row) => row.id === id)?.scope).toBe(scope);
  });

  test("every slot has a cardinality, and the composer is the one `one` and replaceable slot of its kind", () => {
    expect(Object.keys(UI_SLOT_CARDINALITY).sort()).toEqual([...UI_SLOT_IDS].sort());
    expect(rows.filter((row) => row.cardinality === "one").map((row) => row.id)).toEqual(["chat.composer"]);
    expect(rows.find((row) => row.id === "chat.composer")).toMatchObject({ since: 4, kinds: ["panel", "module"], replaceable: true });
    expect(rows.filter((row) => row.replaceable).map((row) => row.id)).toEqual(["app.nav.item", "settings.tab", "chat.composer", "app.palette.item", "app.pane"]);
  });

  test.each([
    ["app.sidebar.right", ["panel", "module"], "app", ["session.id", "session.type", "project.id"]],
    ["app.floating", ["panel", "module"], "app", []],
    ["app.palette.item", ["command"], "app", []],
  ])("the new slot %s takes %j, in scope %s, with bindings %j", (id, kinds, scope, bindings) => {
    expect(rows.find((row) => row.id === id)).toMatchObject({ since: 4, kinds, scope, bindings, cardinality: "many" });
  });

  test("an unknown slot is reported with the plugin, the slot and the nearest valid ids", () => {
    const message = uiUnknownSlotProblem("acme", "chat.turn.assistant.action");
    expect(message).toContain('plugin "acme"');
    expect(message).toContain('slot "chat.turn.assistant.action"');
    expect(message).toContain("chat.turn.assistant.actions");
  });
});
