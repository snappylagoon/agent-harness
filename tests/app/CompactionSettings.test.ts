import { describe, expect, test } from "bun:test";
import "./DomRegister";

import { COMPACTION_APPLY_CHECKPOINTS_PATH, COMPACTION_ENABLED_PATH, COMPACTION_OVER_RATIO_PATH, DEFAULT_COMPACTION_APPLY_CHECKPOINTS, compactionEnabledOf, compactionOptionOf } from "@agent-harness/app/features/settings/Settings";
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

describe("the compaction options are read from compaction, then from the older session summary keys", () => {
  test.each([
    ["nothing stored", {}, undefined],
    ["the new key", { operations: { compaction: { options: { over_ratio: 0.6 } } } }, 0.6],
    ["the new operation key", { operations: { compaction: { operations: { context: { options: { over_ratio: 0.5 } } } } } }, 0.5],
    ["the older aspect key", summaries({ options: { over_ratio: 0.8 } }), 0.8],
    ["the older session key", summaries({ operations: { session: { options: { over_ratio: 0.9 } } } }), 0.9],
    ["the new key wins", { operations: { compaction: { options: { over_ratio: 0.6 } }, summaries: { options: { over_ratio: 0.8 } } } }, 0.6],
  ])("%s", (_name, config, expected) => {
    expect(compactionOptionOf(config, "over_ratio")).toBe(expected);
  });

  test("a change is written to compaction", () => {
    expect(COMPACTION_OVER_RATIO_PATH).toBe("operations.compaction.options.over_ratio");
  });
});

describe("the apply_checkpoints option", () => {
  test("it is written to compaction, and on_threshold is the default", () => {
    expect(COMPACTION_APPLY_CHECKPOINTS_PATH).toBe("operations.compaction.options.apply_checkpoints");
    expect(DEFAULT_COMPACTION_APPLY_CHECKPOINTS).toBe("on_threshold");
  });

  test.each([
    ["nothing stored", {}, undefined],
    ["on_cadence stored under compaction", { operations: { compaction: { options: { apply_checkpoints: "on_cadence" } } } }, "on_cadence"],
    ["on_threshold stored under compaction", { operations: { compaction: { options: { apply_checkpoints: "on_threshold" } } } }, "on_threshold"],
  ])("%s", (_name, config, expected) => {
    expect(compactionOptionOf(config, "apply_checkpoints")).toBe(expected);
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
