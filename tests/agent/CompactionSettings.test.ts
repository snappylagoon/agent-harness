import { describe, expect, test } from "bun:test";

import { OperationsSettingsSchema, compactionFromLegacy, operationSettings } from "@agent-harness/agent/records/Settings";
import { OPERATIONS } from "@agent-harness/core/operations/Names";

const effective = (raw: unknown) => operationSettings(OperationsSettingsSchema.parse(raw), "compaction.context").options;

describe("compaction settings read fallback", () => {
  const defaults = OPERATIONS["compaction.context"].optionDefaults;
  const cases: readonly [string, unknown, Record<string, unknown>][] = [
    ["old at aspect level", { summaries: { options: { window_tokens: 1000 } } }, { ...defaults, window_tokens: 1000 }],
    ["old at operation level", { summaries: { operations: { session: { options: { strategy: "window" } } } } }, { ...defaults, strategy: "window" }],
    ["new only", { compaction: { options: { keep_recent_turns: 5 } } }, { ...defaults, keep_recent_turns: 5 }],
    [
      "both: new wins",
      { summaries: { options: { keep_recent_turns: 9 } }, compaction: { options: { keep_recent_turns: 5 } } },
      { ...defaults, keep_recent_turns: 5 },
    ],
    ["neither", { summaries: { enabled: true } }, defaults],
  ];

  test.each(cases)("%s", (_name, raw, expected) => {
    expect(effective(raw)).toEqual(expected);
  });

  test("operationSettings falls back for an already typed object", () => {
    const typed = { summaries: { options: { over_ratio: 0.5 } } } as never;
    expect(operationSettings(typed, "compaction.context").options).toEqual({ ...defaults, over_ratio: 0.5 });
  });

  test("the input stays unchanged and summaries keeps its other keys", () => {
    const raw = {
      summaries: {
        enabled: true,
        prompt: "p",
        budget: { max_tokens: 10 },
        options: { window_tokens: 1000 },
        operations: { session: { budget: { max_tokens: 5 }, options: { over_ratio: 0.4 } } },
      },
    };
    const before = structuredClone(raw);
    const out = compactionFromLegacy(raw) as { summaries: unknown; compaction: unknown };
    expect(raw).toEqual(before);
    expect(out.summaries).toEqual({ enabled: true, prompt: "p", budget: { max_tokens: 10 }, operations: { session: { budget: { max_tokens: 5 } } } });
    expect(out.compaction).toEqual({ options: { window_tokens: 1000 }, operations: { context: { options: { over_ratio: 0.4 } } } });
  });
});
