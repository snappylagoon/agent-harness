import { describe, expect, test } from "bun:test";

import { checkPluginEventType, pluginEventPrefix, pluginEventSource, pluginSubscribeTopicProblem } from "@agent-harness/event-bus";

const cases: Array<[string, string, string, boolean]> = [
  ["own prefix", "notes", "plugin.notes.saved", true],
  ["own prefix, deep", "notes", "plugin.notes.a.b.c", true],
  ["three segments ending in create", "notes", "plugin.notes.create", true],
  ["other plugin prefix", "notes", "plugin.other.saved", false],
  ["bare id", "notes", "plugin.notes", false],
  ["bare id with dot", "notes", "plugin.notes.", false],
  ["four segments ending in create", "notes", "plugin.notes.items.create", false],
  ["four segments ending in update", "notes", "plugin.notes.items.update", false],
  ["four segments ending in delete", "notes", "plugin.notes.items.delete", false],
  ["wildcard", "notes", "plugin.notes.*", false],
  ["double wildcard", "notes", "plugin.notes.**", false],
  ["reserved id enabled", "enabled", "plugin.enabled.x", false],
  ["reserved id disabled", "disabled", "plugin.disabled.x", false],
  ["empty segment", "notes", "plugin.notes..x", false],
];

describe("checkPluginEventType", () => {
  for (const [name, id, type, ok] of cases) {
    test(`${name}: ${type} is ${ok ? "accepted" : "refused"}`, () => {
      const result = checkPluginEventType(id, type);
      expect(result.ok).toBe(ok);
      if (!result.ok) {
        expect(result.reason.length).toBeGreaterThan(0);
      }
    });
  }

  test("source and prefix helpers", () => {
    expect(pluginEventSource("notes")).toBe("plugin:notes");
    expect(pluginEventPrefix("notes")).toBe("plugin.notes.");
  });
});

describe("pluginSubscribeTopicProblem", () => {
  const topics: Array<[string, boolean]> = [
    ["turn.*", true],
    ["session.**", true],
    ["**", true],
    ["", false],
    ["a..b", false],
    ["**.a", false],
    ["tu*n.x", false],
  ];
  for (const [topic, ok] of topics) {
    test(`"${topic}" is ${ok ? "valid" : "a problem"}`, () => {
      expect(pluginSubscribeTopicProblem(topic) === null).toBe(ok);
    });
  }
});
