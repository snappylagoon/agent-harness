import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core";
import { operationSettings } from "@agent-harness/agent";
import { compactionOf } from "@agent-harness/sessions/graphs/Compaction";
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
