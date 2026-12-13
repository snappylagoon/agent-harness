import { expect, test } from "bun:test";

import { DEFAULT_MEANING_FLOOR, floorFamilies, meaningFloorOf } from "@agent-harness/sessions/search/RelevanceFloors";
import { recallFloorOf } from "@agent-harness/sessions/Recall";
import { RECALL_DEFAULTS } from "@agent-harness/sessions/SettingsLadder";

// The right fact scored 0.19 (Titan v2), 0.39 (Cohere v3), 0.22 (Cohere v4), 0.53 (nomic): docs/specs/reports/LIVE_BEDROCK_CHECK.md, section 2.
const RIGHT_MIN = { "titan-v2": 0.186, "cohere-v3": 0.387, "cohere-v4": 0.223, nomic: 0.532 } as const;
const UNRELATED_MAX = { "titan-v2": 0.078, "cohere-v3": 0.298, "cohere-v4": 0.084, nomic: 0.401 } as const;

test("each model's floor sits above its unrelated facts and below its right ones", () => {
  for (const { family, floor } of floorFamilies()) {
    const key = family as keyof typeof RIGHT_MIN;
    expect(floor).toBeGreaterThan(UNRELATED_MAX[key]);
    expect(floor).toBeLessThan(RIGHT_MIN[key]);
  }
});

test("a model is found by its id, with or without its provider or inference-profile prefix", () => {
  expect(meaningFloorOf("bedrock-eu:amazon.titan-embed-text-v2:0")).toBe(0.12);
  expect(meaningFloorOf("bedrock-eu:cohere.embed-multilingual-v3")).toBe(0.34);
  expect(meaningFloorOf("bedrock-eu:cohere.embed-english-v3")).toBe(0.34);
  expect(meaningFloorOf("bedrock-eu:eu.cohere.embed-v4:0")).toBe(0.15);
  expect(meaningFloorOf("ollama:nomic-embed-text:latest")).toBe(0.42);
});

test("a model not measured, or none, gets the default", () => {
  expect(meaningFloorOf("ollama:qwen3-embedding")).toBe(DEFAULT_MEANING_FLOOR);
  expect(meaningFloorOf("fake:embed")).toBe(DEFAULT_MEANING_FLOOR);
  expect(meaningFloorOf(null)).toBe(DEFAULT_MEANING_FLOOR);
});

// [recall.minRelevance, the query was embedded, the model, the floor recall applies]
const RECALL_FLOORS = [
  [null, true, "bedrock:amazon.titan-embed-text-v2:0", 0.12],
  [null, true, "ollama:nomic-embed-text", 0.42],
  [null, false, null, 0.4],
  [0.3, true, "bedrock:amazon.titan-embed-text-v2:0", 0.3],
] as const;

test.each(RECALL_FLOORS)("recall with minRelevance %p, embedded %p, model %p gates at %p", (minRelevance, semantic, model, expected) => {
  expect(recallFloorOf({ ...RECALL_DEFAULTS, minRelevance }, semantic, model)).toBe(expected);
});
