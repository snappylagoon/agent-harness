import { describe, expect, test } from "bun:test";

import { APPLY_CHECKPOINTS, OPERATIONS } from "@agent-harness/core";
import { operationSettings } from "@agent-harness/agent";
import { compactionNode, compactionOf } from "@agent-harness/sessions/graphs/Compaction";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";

const read = (operations: unknown) => compactionOf(SessionConfigSchema.parse({ operations }));

describe("compaction options are read from compaction.context", () => {
  test.each([
    ["the new key", { compaction: { options: { over_ratio: 0.5, keep_recent_turns: 4 } } }],
    ["the old summaries aspect (read fallback)", { summaries: { options: { over_ratio: 0.5, keep_recent_turns: 4 } } }],
    ["the old summaries.session operation (read fallback)", { summaries: { operations: { session: { options: { over_ratio: 0.5, keep_recent_turns: 4 } } } } }],
  ])("%s", (_name, operations) => {
    const options = read(operations).options;
    expect(options.over_ratio).toBe(0.5);
    expect(options.keep_recent_turns).toBe(4);
  });

  test("the summarizer settings are not those of compaction", () => {
    const config = SessionConfigSchema.parse({ operations: { compaction: { options: { over_ratio: 0.5 } } } });
    expect(operationSettings(config.operations, OPERATIONS["summaries.session"].id).options).not.toHaveProperty("over_ratio");
  });
});

describe("the compaction node takes its thresholds from compaction.context", () => {
  test.each([
    ["on, with options", { summaries: { enabled: true }, compaction: { options: { over_ratio: 0.5, keep_recent_turns: 4 } } }, 0.5, 4],
    ["on, old fields only (read fallback)", { summaries: { enabled: true, options: { over_ratio: 0.6, keep_recent_turns: 3 } } }, 0.6, 3],
  ])("%s", (_name, operations, ratio, turns) => {
    const node = compactionNode(SessionConfigSchema.parse({ operations }));
    expect(node?.summarizer.overRatio).toBe(ratio);
    expect(node?.summarizer.keepRecentTurns).toBe(turns);
  });

  test("off when summaries is disabled", () => {
    expect(compactionNode(SessionConfigSchema.parse({ operations: { summaries: { enabled: false } } }))).toBeNull();
  });
});

describe("the compaction node and prune_tool_outputs", () => {
  test.each([
    ["not set: off", { summaries: { enabled: true } }, false],
    ["set on", { summaries: { enabled: true }, compaction: { options: { prune_tool_outputs: true } } }, true],
    ["set off", { summaries: { enabled: true }, compaction: { options: { prune_tool_outputs: false } } }, false],
  ])("%s", (_name, operations, expected) => {
    expect(compactionNode(SessionConfigSchema.parse({ operations }))?.pruneToolOutputs).toBe(expected);
  });

  test("the node is the staged Compact node named compaction", () => {
    const node = compactionNode(SessionConfigSchema.parse({ operations: { summaries: { enabled: true } } }));
    expect(node?.name).toBe("compaction");
    expect(node?.bindCheckpoints).toBe(true);
  });
});

describe("the compaction node takes apply_checkpoints from compaction.context", () => {
  test.each([
    ["not set: on_threshold", {}, APPLY_CHECKPOINTS.OnThreshold],
    ["on_cadence", { apply_checkpoints: APPLY_CHECKPOINTS.OnCadence }, APPLY_CHECKPOINTS.OnCadence],
  ])("%s", (_name, options, expected) => {
    const node = compactionNode(SessionConfigSchema.parse({ operations: { summaries: { enabled: true }, compaction: { options } } }));
    expect(node?.applyCheckpoints).toBe(expected);
  });
});
