import { describe, expect, test } from "bun:test";
import "./DomRegister";

import { COMPACTION_ENABLED_PATH, compactionEnabledOf } from "@agent-harness/app/features/settings/Settings";
import { SECTIONS_OF_VIEW } from "@agent-harness/app/features/settings/TypeSettingsEditor";
import { SessionsView } from "@agent-harness/app/features/operations/View";

const summaries = (value: unknown) => ({ operations: { summaries: value } });

describe("compaction is its own switch, apart from the per-turn summaries", () => {
  test.each([
    ["nothing stored", {}, false],
    ["the summaries master switch on, compaction unset", summaries({ enabled: true }), true],
    ["compaction on by itself", summaries({ operations: { session: { enabled: true } } }), true],
    ["compaction off while the master is on", summaries({ enabled: true, operations: { session: { enabled: false } } }), false],
    ["the master off wins over compaction on", summaries({ enabled: false, operations: { session: { enabled: true } } }), false],
    ["per-turn summaries on do not turn compaction on", summaries({ operations: { turn: { enabled: true } } }), false],
  ])("%s", (_name, config, expected) => {
    expect(compactionEnabledOf(config)).toBe(expected);
  });

  test("its switch writes the session override, not the master switch", () => {
    expect(COMPACTION_ENABLED_PATH).toBe("operations.summaries.operations.session.enabled");
  });
});

describe("the sections each view lists", () => {
  const listed = (hidden: readonly string[]): string[] =>
    ["model", "approvals", "tasks", "automations", "compaction", "memory", "limits", "tools", "browser", "advanced"].filter((name) => !hidden.includes(name));

  test.each([
    ["general", SessionsView.General, ["model", "approvals", "tasks", "limits", "tools", "browser", "advanced"]],
    ["memory", SessionsView.Memory, ["memory"]],
    ["compaction", SessionsView.Compaction, ["compaction"]],
    ["search", "search", ["model", "approvals", "tasks", "compaction", "memory", "limits", "tools", "browser", "advanced"]],
  ])("%s", (_name, view, expected) => {
    expect(listed(SECTIONS_OF_VIEW[view] ?? [])).toEqual(expected);
  });
});
