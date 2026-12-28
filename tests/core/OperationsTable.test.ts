import { describe, expect, test } from "bun:test";

import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS, OVER_RATIO } from "@agent-harness/agent/default/Defaults";
import {
  ASPECT_IDS,
  ASPECTS,
  ENDPOINT_KINDS,
  OPERATIONS,
  OPERATION_IDS,
  OPERATION_PROMPT_IDS,
  isOperationId,
  operationPromptId,
} from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { DECIDE_PROMPT, PERMISSION_CHECK_PROMPT, TITLE_PROMPT } from "@agent-harness/core/operations/Prompts";

const { Chat, Rerank, Embedding, Decision, Extraction } = ENDPOINT_KINDS;

const TABLE: readonly (readonly [OperationId, string, string, readonly string[], object])[] = [
  ["title.generate", "title", "op_title_generate", [Chat, Extraction], { maxOutputTokens: 512 }],
  ["memory.extract", "memory", "op_memory_extract", [Chat, Extraction], { maxOutputTokens: 2048 }],
  ["memory.recall", "memory", "op_memory_recall", [Rerank, Embedding, Decision, Chat], { maxOutputTokens: 512, temperature: 0.1 }],
  ["memory.resolve", "memory", "op_memory_resolve", [Decision, Chat], { maxOutputTokens: 512, temperature: 0.1 }],
  ["decisions.decide", "decisions", "op_decisions_decide", [Decision, Chat], { maxOutputTokens: 512, temperature: 0.1 }],
  ["decisions.classify", "decisions", "op_decisions_classify", [Decision, Chat], { maxOutputTokens: 512, temperature: 0.1 }],
  ["permission.check", "permission", "op_decide", [Decision, Chat], { maxOutputTokens: 512, temperature: 0.1 }],
  ["summaries.session", "summaries", "op_summaries_session", [Chat], {}],
  ["compaction.context", "compaction", "op_summaries_session", [Chat], {}],
  ["summaries.turn", "summaries", "op_summaries_turn", [Chat], {}],
  ["summaries.commit", "summaries", "op_summaries_commit", [Chat], { maxOutputTokens: 512, temperature: 0.1 }],
  ["catalogue.select", "catalogue", "op_catalogue_select", [Rerank, Decision, Chat], { maxOutputTokens: 512, temperature: 0.1 }],
];

describe("the operations table", () => {
  test("it lists the twelve operations of the seven aspects, and nothing else", () => {
    expect([...OPERATION_IDS]).toEqual(TABLE.map(([id]) => id));
    expect([...ASPECT_IDS]).toEqual(["title", "memory", "decisions", "permission", "summaries", "compaction", "catalogue"]);
    expect(new Set(OPERATION_PROMPT_IDS).size).toBe(OPERATION_PROMPT_IDS.length);
  });

  test.each(TABLE)("%s: aspect, prompt, endpoints and defaults", (id, aspect, prompt, endpoints, defaults) => {
    const entry = OPERATIONS[id];
    expect(entry.id).toBe(id);
    expect<string>(id).toBe(`${entry.aspect}.${entry.operation}`);
    expect<string>(entry.aspect).toBe(aspect);
    expect<string>(operationPromptId(id)).toBe(prompt);
    expect<string[]>([...entry.endpoints]).toEqual([...endpoints]);
    expect<object>(entry.defaults).toEqual(defaults);
    expect(ASPECTS[entry.aspect].operations as readonly string[]).toContain(entry.operation);
  });

  test.each([
    ["an unknown key", "title.generate", { nope: 1 }],
    ["a value out of range", "memory.recall", { candidates: 101 }],
    ["a camelCase spelling", "memory.recall", { maxItems: 3 }],
    ["a label mode that does not exist", "memory.extract", { labels: { mode: "any" } }],
    ["an unknown strategy", "compaction.context", { strategy: "truncate" }],
    ["a key of another operation", "memory.resolve", { sources: "tenant" }],
  ] as const)("the option schema refuses %s", (_name, id, options) => {
    expect(OPERATIONS[id].optionsSchema.safeParse(options).success).toBe(false);
  });

  test.each([
    ["title.generate", { guidance: "a support chat" }],
    ["memory.extract", { kinds: ["fact"], max_items: 5, visibility: "owner", timing: "in_turn", labels: { mode: "off" } }],
    ["memory.recall", { sources: "tenant", candidates: 10, min_relevance: 0.2, max_items: 3, max_tokens: 100, judge: false }],
    ["memory.resolve", { same_above: 0.9, ask_above: 0.4, candidates: 3 }],
    ["compaction.context", { strategy: "window", window_tokens: 1000, keep_recent_turns: 1, over_ratio: 0.5, keep_recent_batches: 2 }],
    ["catalogue.select", { recent: 4, recent_chars: 200 }],
  ] as const)("the option schema of %s takes its knobs", (id, options) => {
    expect(OPERATIONS[id].optionsSchema.parse(options)).toEqual(options as never);
  });

  test("every default option value is valid for its own schema", () => {
    for (const id of OPERATION_IDS) {
      expect(OPERATIONS[id].optionsSchema.safeParse(OPERATIONS[id].optionDefaults).success).toBe(true);
    }
  });

  test("the compaction defaults are the ones the default graphs use", () => {
    expect(OPERATIONS["compaction.context"].optionDefaults).toMatchObject({
      over_ratio: OVER_RATIO,
      keep_recent_turns: KEEP_RECENT_TURNS,
      keep_recent_batches: KEEP_RECENT_BATCHES,
    });
  });

  test("the permission check shares the decide wording under its own prompt id", () => {
    expect(PERMISSION_CHECK_PROMPT.template).toBe(DECIDE_PROMPT.template);
    expect([PERMISSION_CHECK_PROMPT.name, DECIDE_PROMPT.name, TITLE_PROMPT.name]).toEqual(["op_decide", "op_decisions_decide", "op_title_generate"]);
  });

  test("ids are recognised, and nothing else is", () => {
    expect(isOperationId("memory.recall")).toBe(true);
    expect([isOperationId("memory_recall"), isOperationId("memory"), isOperationId("toString"), isOperationId(3)]).toEqual([false, false, false, false]);
  });
});
