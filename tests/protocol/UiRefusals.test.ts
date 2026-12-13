import { describe, expect, test } from "bun:test";

import { UI_APP_ACTIONS, UI_ICONS, UI_SLOT_BINDINGS, UI_SLOT_IDS, UI_SLOT_KINDS, uiClosest, uiEntryProblems } from "@agent-harness/protocol/wire/Ui";
import { uiPluginStructureProblems } from "@agent-harness/protocol/wire/UiPlugin";

// A refusal that names an unknown member ends with `available: ...` (the valid names, read from the tables that enforce them) and, when one is close, `did you mean`.

const link = { slot: "app.nav.item", order: 1, kind: "link", label: "Docs", route: "/a" };
const screen = (blocks: unknown[]) => ({ slot: "app.nav.item", order: 1, kind: "screen", title: "T", sections: [{ blocks }] });

const ENTRY_ROWS: readonly (readonly [string, unknown, string[], string])[] = [
  ["unknown slot", { ...link, slot: "app.nav.itme" }, [...UI_SLOT_IDS], "app.nav.item"],
  ["unknown kind", { ...link, kind: "linkk" }, ["link", "button", "panel"], "link"],
  ["unknown kind for a slot", { slot: "chat.header.actions", order: 1, kind: "panel", title: "x", blocks: [{ kind: "markdown", text: "x" }] }, [...UI_SLOT_KINDS["chat.header.actions"]], ""],
  ["unknown binding", { slot: "chat.turn.assistant.actions", order: 1, kind: "button", label: "x", action: { type: "command", name: "x", args: { a: "${turn.idd}" } } }, [...UI_SLOT_BINDINGS["chat.turn.assistant.actions"]], "turn.id"],
  ["unknown entry field", { ...link, lable: "x" }, ["label", "route", "slot"], "label"],
  ["unknown block kind", screen([{ kind: "tabel" }]), ["key_value", "table", "markdown"], "table"],
  ["unknown icon", { ...link, icon: "stars" }, [...UI_ICONS], "star"],
  ["unknown data method", { slot: "chat.thread.before", order: 1, kind: "table", columns: ["a"], fields: ["a"], source: { method: "sessions.lst" } }, ["sessions.list", "projects.list"], "sessions.list"],
  ["unknown app action", { slot: "app.nav.item", order: 1, kind: "button", label: "x", action: { type: "app", id: "open_setings" } }, [...UI_APP_ACTIONS], "open_settings"],
];

describe("an unknown member in an entry lists what is valid", () => {
  test.each(ENTRY_ROWS)("%s", (_name, entry, valid, near) => {
    const problems = uiEntryProblems(entry).join("\n");
    expect(problems).toContain("available:");
    for (const name of valid) {
      expect(problems).toContain(name);
    }
    if (near !== "") {
      expect(problems).toContain(`did you mean "${near}"?`);
    }
  });
});

describe("an unknown member of the manifest", () => {
  test("an unknown field lists the manifest fields and the nearest one", () => {
    const manifest = { id: "acme", name: "A", version: "1.0.0", contract: 1, manifestVersion: 1, source: "local", entrys: [], entries: [{ id: "acme.a", ...link }] };
    const problems = uiPluginStructureProblems(manifest, "acme").join("\n");
    expect(problems).toContain('Unrecognized key: "entrys"');
    expect(problems).toContain("available: id, name, version, contract, manifestVersion, engines, source, integrity, entries");
    expect(problems).toContain('did you mean "entries"?');
  });
});

describe("uiClosest", () => {
  test.each([
    ["pinn", ["pin", "star"], "pin"],
    ["zzzzzz", ["pin", "star"], undefined],
  ])("%s", (wanted, names, expected) => {
    expect(uiClosest(wanted, names)).toBe(expected);
  });
});
