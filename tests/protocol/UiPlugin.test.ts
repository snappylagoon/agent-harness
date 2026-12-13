import { describe, expect, test } from "bun:test";

import { acceptsRisk, uiPluginProblems, uiPluginUnmet } from "@agent-harness/protocol/wire/UiPlugin";

// The plugin manifest of docs/specs/UI_PLUGINS_PLAN.md (4.1, 6.4, 7.1): one row per rule, then the compatibility gate.

const entry = { id: "acme.pin", slot: "app.nav.item", order: 1, kind: "link", label: "Pin", url: "https://example.com" };
const good = { id: "acme", name: "Acme", version: "1.0.0", contract: 1, manifestVersion: 1, source: "local", entries: [entry] };
const context = { folderName: "acme", hostContract: 3, hostVersion: "1.2.0" };
const problems = (manifest: unknown): string[] => uiPluginProblems(manifest, context);

describe("uiPluginProblems", () => {
  test("a good manifest has none", () => {
    expect(problems(good)).toEqual([]);
  });

  test.each([
    ["the id is not the folder name", { ...good, id: "other", entries: [{ ...entry, id: "other.pin" }] }, 'id "other" must equal the folder name "acme"'],
    ["an entry id without the plugin prefix", { ...good, entries: [{ ...entry, id: "pin" }] }, 'entry "pin": the id must start with "acme."'],
    ["an entry id used twice", { ...good, entries: [entry, entry] }, 'entry "acme.pin": the id is used twice'],
    ["a bad entry", { ...good, entries: [{ ...entry, slot: "composer.banner" }] }, 'entry "acme.pin": slot:'],
    ["a contract above the host's", { ...good, contract: 4 }, "contract 4 is above this host's contract 3"],
    ["an engines range that excludes the host", { ...good, engines: { harness: "^2" } }, 'engines.harness "^2" excludes the running version 1.2.0'],
    ["an unknown scope", { ...good, entries: [{ ...entry, requires: { scope: ["nope:all"] } }] }, 'requires.scope "nope:all" is not a known scope'],
    ["no entries", { ...good, entries: [] }, "entries:"],
    ["a module entry in a plugin of contract 4", { ...good, entries: [{ id: "acme.m", slot: "app.floating", order: 1, kind: "module", title: "M", entry: "module.js", requires: { contract: 5 } }] }, "declares contract 5 or higher"],
  ])("%s", (_name, manifest, message) => {
    expect(problems(manifest).some((problem) => problem.includes(message))).toBe(true);
  });

  test("an engines range the host satisfies passes", () => {
    expect(problems({ ...good, engines: { harness: "^1" } })).toEqual([]);
  });
});

describe("the compatibility gate", () => {
  test("names what is unmet, structured", () => {
    expect(uiPluginUnmet({ ...good, contract: 9, engines: { harness: ">=3" } }, context)).toEqual({ contract: { need: 9, have: 3 }, engines: { need: ">=3", have: "1.2.0" } });
    expect(uiPluginUnmet(good, context)).toBeNull();
  });

  test.each([
    ["the exact triple", { plugin: "acme", version: "1.0.0", host: "1.2.0" }, true],
    ["another plugin version", { plugin: "acme", version: "1.0.1", host: "1.2.0" }, false],
    ["another host", { plugin: "acme", version: "1.0.0", host: "1.3.0" }, false],
    ["none", undefined, false],
  ])("accept_risk: %s", (_name, accept, expected) => {
    expect(acceptsRisk(accept, "acme", "1.0.0", "1.2.0")).toBe(expected);
  });
});
