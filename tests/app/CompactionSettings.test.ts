import { describe, expect, test } from "bun:test";
import "./DomRegister";

import { COMPACTION_ENABLED_PATH, compactionEnabledOf, compactionOptionOf } from "@agent-harness/app/features/settings/Settings";
import { SECTIONS_OF_VIEW } from "@agent-harness/app/features/settings/TypeSettingsEditor";
import { SessionsView } from "@agent-harness/app/features/operations/View";

const compaction = (value: unknown) => ({ operations: { compaction: value } });

describe("the compaction switch", () => {
  test.each([
    ["nothing stored", {}, true],
    ["off for the aspect", compaction({ enabled: false }), false],
    ["off for the operation", compaction({ operations: { context: { enabled: false } } }), false],
    ["the summaries switch does not turn it off", { operations: { summaries: { enabled: false } } }, true],
  ])("%s", (_name, config, expected) => {
    expect(compactionEnabledOf(config)).toBe(expected);
  });

  test("it writes the compaction aspect", () => {
    expect(COMPACTION_ENABLED_PATH).toBe("operations.compaction.enabled");
  });
});

describe("a stored compaction option", () => {
  test.each([
    ["nothing stored", {}, undefined],
    ["the aspect key", compaction({ options: { trigger_ratio: 0.6 } }), 0.6],
    ["the operation key wins", compaction({ options: { trigger_ratio: 0.6 }, operations: { context: { options: { trigger_ratio: 0.5 } } } }), 0.5],
  ])("%s", (_name, config, expected) => {
    expect(compactionOptionOf(config, "trigger_ratio")).toBe(expected);
  });
});

describe("the sections each view lists", () => {
  const listed = (hidden: readonly string[]): string[] =>
    ["model", "approvals", "tasks", "automations", "compaction", "memory", "limits", "tools", "browser", "advanced"].filter((name) => !hidden.includes(name));

  test.each([
    ["general", SessionsView.General, ["model", "approvals", "tasks", "limits", "tools", "browser", "advanced"]],
    ["memory", SessionsView.Memory, ["memory"]],
    ["compaction", SessionsView.Compaction, ["compaction"]],
  ])("%s", (_name, view, expected) => {
    expect(listed(SECTIONS_OF_VIEW[view] ?? [])).toEqual(expected);
  });
});
