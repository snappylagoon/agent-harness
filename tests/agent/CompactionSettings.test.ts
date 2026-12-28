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
    expect(out.compaction).toEqual({ options: { window_tokens: 1000 }, operations: { context: { prompt: "p", options: { over_ratio: 0.4 } } } });
  });
});

describe("removed compaction settings", () => {
  const read = (raw: unknown) => operationSettings(OperationsSettingsSchema.parse(raw), "compaction.context");
  const session = (value: unknown) => ({ summaries: { operations: { session: value } } });
  const model = [{ endpoint: "chat", model: "a/old" }];
  const newer = [{ endpoint: "chat", model: "a/new" }];
  const trigger = (mode: string, tokens?: number) => ({ trigger_mode: mode, ...(tokens === undefined ? {} : { trigger_tokens: tokens }) });
  const withModel = (name: string) => ({ executors: [expect.objectContaining({ model: name })] });

  const cases: readonly [string, unknown, Record<string, unknown>][] = [
    ["the session switch off", session({ enabled: false }), { enabled: false }],
    ["the summaries switch off", { summaries: { enabled: false } }, { enabled: false }],
    ["a new switch wins", { ...session({ enabled: false }), compaction: { enabled: true } }, { enabled: true }],
    ["the session model", session({ executors: model }), withModel("a/old")],
    ["a new model wins", { ...session({ executors: model }), compaction: { executors: newer } }, withModel("a/new")],
    ["the session prompt", session({ prompt: "mine" }), { prompt: "mine" }],
    ["a token cap", { compaction: { options: { summarize_over_tokens: 50_000 } } }, { options: trigger("every_tokens", 50_000) }],
    ["a token cap under summaries", session({ options: { summarize_over_tokens: 50_000 } }), { options: trigger("every_tokens", 50_000) }],
    ["a new mode wins", { compaction: { options: { summarize_over_tokens: 50_000, trigger_mode: "window" } } }, { options: trigger("window") }],
    ["a new token count wins", { compaction: { options: { summarize_over_tokens: 50_000, trigger_tokens: 9_000 } } }, { options: trigger("window", 9_000) }],
    ["a cap with no room for the sizes is ignored", { compaction: { options: { summarize_over_tokens: 100, recent_tokens: 80, block_max_tokens: 40 } } }, { options: trigger("window") }],
    [
      "the other removed names are accepted",
      { summaries: { options: { every_turns: 2, every_messages: 3, every_tokens: 4 } }, compaction: { options: { keep_recent_turns: 2, keep_recent_batches: 3, apply_checkpoints: "on_cadence", prune_tool_outputs: true, strategy: "summarize" } } },
      { enabled: true, options: trigger("window") },
    ],
  ];

  test.each(cases)("%s", (_name, raw, expected) => {
    expect(read(raw)).toMatchObject(expected);
  });
});
