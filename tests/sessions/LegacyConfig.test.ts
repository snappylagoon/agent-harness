import { describe, expect, test } from "bun:test";

import { upgradeLegacySessionConfig } from "@agent-harness/sessions/records/LegacyConfig";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { CHAT, EVALUATION } from "@agent-harness/sessions/Seed";
import { validatedJson } from "@agent-harness/storage/orm/mikro/Types";

// A settings row the earlier version stored (a type seeded then, a session's own settings) holds `graph.history`, `graph.title`
// and `graph.memory`. The schema no longer has them, and the stored column is validated on every read: it stopped the engine at
// start (`unrecognized_keys` at `graph`). The column now reads such a row as what it means today.

const OLD_CHAT = {
  agent: { budget: { maxSteps: null } },
  graph: {
    history: { strategy: "summarize", summarizeOverTokens: 24_000, keepRecentTurns: 4 },
    title: { enabled: true },
    memory: { enabled: true, inject: true },
  },
  feedback: { collect: true },
};

const parsed = (raw: unknown) => SessionConfigSchema.parse(upgradeLegacySessionConfig(raw));

describe("a stored settings document written before the operations moved", () => {
  test("is refused by the current schema as it is: the failure to start", () => {
    expect(() => SessionConfigSchema.parse(OLD_CHAT)).toThrow(/graph/);
  });

  test("the chat type's old seed reads as the chat seed of today (so the seed recognises it)", () => {
    const upgraded = parsed({ ...OLD_CHAT, graph: { ...OLD_CHAT.graph, history: { ...OLD_CHAT.graph.history, summarizeOverTokens: undefined, keepRecentTurns: undefined } } });
    expect(upgraded.operations?.title).toEqual(CHAT.config.operations?.title);
    expect(upgraded.operations?.memory).toEqual(CHAT.config.operations?.memory);
    expect(upgraded.operations?.summaries?.enabled).toBe(true);
  });

  test.each([
    ["the evaluation window", { graph: { history: { strategy: "window", windowTokens: 32_000 } } }, EVALUATION.config.operations],
  ])("%s", (_name, raw, expected) => {
    expect(parsed(raw).operations).toEqual(expected);
  });

  test.each([
    ["title off with guidance", { graph: { title: { enabled: false, guidance: "short" } } }, { title: { enabled: false, options: { guidance: "short" } } }],
    ["turn summaries on", { graph: { turnSummary: { enabled: true } } }, { summaries: { operations: { turn: { enabled: true } } } }],
    ["catalogue check off", { graph: { catalogCheck: "off" } }, { catalogue: { enabled: false } }],
    [
      "recall and resolve settings (camelCase and snake_case read alike)",
      { graph: { memory: { recall: { enabled: true, judge: true, minRelevance: 0.4 }, resolve: { same_above: 0.95 } } } },
      { memory: { operations: { recall: { enabled: true, options: { judge: true, min_relevance: 0.4 } }, resolve: { options: { same_above: 0.95 } } } } },
    ],
    ["a key the old graph never had is dropped", { graph: { title: { enabled: true }, bogus: 1 } }, { title: { enabled: true } }],
  ])("%s", (_name, raw, expected) => {
    expect(parsed(raw).operations).toEqual(expected);
  });

  test("a setting already written in the new shape wins over the legacy one", () => {
    const upgraded = parsed({ graph: { title: { enabled: true } }, operations: { title: { enabled: false } } });
    expect(upgraded.operations?.title?.enabled).toBe(false);
  });

  test.each([
    ["no graph", { feedback: { collect: true } }],
    ["an empty graph", { graph: {} }],
    ["not an object", "x"],
  ])("%s is returned as it is", (_name, raw) => {
    expect(upgradeLegacySessionConfig(raw)).toBe(raw);
  });
});

describe("the settings column", () => {
  const NO_PLATFORM = undefined as never;
  const Column = validatedJson(SessionConfigSchema, { sparse: true, upgrade: upgradeLegacySessionConfig });
  const Plain = validatedJson(SessionConfigSchema, { sparse: true });

  test("reads an old row instead of throwing, and returns the upgraded document", () => {
    const read = new Column().convertToJSValue(JSON.stringify(OLD_CHAT), NO_PLATFORM) as { graph?: unknown; operations?: unknown };
    expect(read.graph).toBeUndefined();
    expect(read.operations).toBeDefined();
  });

  test("without the upgrade the same row throws (what the engine hit at start)", () => {
    expect(() => new Plain().convertToJSValue(JSON.stringify(OLD_CHAT), NO_PLATFORM)).toThrow();
  });
});
