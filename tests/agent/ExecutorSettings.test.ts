import { describe, expect, test } from "bun:test";

import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { DECISION_PRESET_CONFIDENCE, DECISION_PRESET_OPERATIONS, decisionPresetChain } from "@agent-harness/agent/operations/DecisionPreset";
import { ExecutorSchema, OperationsSettingsSchema } from "@agent-harness/agent/records/Settings";

const { Chat, Decision, Rerank, Embedding, Extraction } = ENDPOINT_KINDS;

describe("executor entries by endpoint", () => {
  const accepted: { name: string; entry: Record<string, unknown> }[] = [
    { name: "chat on the inherited model", entry: { endpoint: Chat } },
    { name: "decision with a floor, shadow and a calibration", entry: { endpoint: Decision, model: "d:one", min_confidence: 0.9, shadow: true, calibration: { id: "c1", expires_at: "2027-01-01T00:00:00Z" } } },
    { name: "decision with a question kind and no floor", entry: { endpoint: Decision, model: "d:one", request: { question: "choice" } } },
    { name: "decision with a calibration that ages out", entry: { endpoint: Decision, model: "d:one", calibration: { id: "c1", calibrated_at: "2026-01-01T00:00:00Z", max_age_days: 30 } } },
    { name: "rerank with thresholds and caps", entry: { endpoint: Rerank, model: "r:one", high: 0.8, low: 0.2, max_picks: 3, precision_target: 0.95 } },
    { name: "embeddings", entry: { endpoint: Embedding, model: "e:one", shadow: true } },
    { name: "extractions", entry: { endpoint: Extraction, model: "x:one", min_confidence: 0.5 } },
  ];
  test.each(accepted)("accepts $name", ({ entry }) => {
    expect(ExecutorSchema.safeParse(entry).success).toBe(true);
  });

  const rejected: { name: string; entry: Record<string, unknown> }[] = [
    { name: "rerank with high equal to low", entry: { endpoint: Rerank, model: "r:one", high: 0.5, low: 0.5 } },
    { name: "rerank with high below low", entry: { endpoint: Rerank, model: "r:one", high: 0.2, low: 0.8 } },
    { name: "rerank without thresholds", entry: { endpoint: Rerank, model: "r:one" } },
    { name: "rerank with a threshold above 1", entry: { endpoint: Rerank, model: "r:one", high: 1.5, low: 0.2 } },
    { name: "rerank with max_picks of 0", entry: { endpoint: Rerank, model: "r:one", high: 0.8, low: 0.2, max_picks: 0 } },
    { name: "rerank with a precision target above 1", entry: { endpoint: Rerank, model: "r:one", high: 0.8, low: 0.2, precision_target: 2 } },
    { name: "decision without a model", entry: { endpoint: Decision } },
    { name: "decision with a floor above 1", entry: { endpoint: Decision, model: "d:one", min_confidence: 1.2 } },
    { name: "decision with an unknown question kind", entry: { endpoint: Decision, model: "d:one", request: { question: "box" } } },
    { name: "decision with a calibration that has no id", entry: { endpoint: Decision, model: "d:one", calibration: { expires_at: "2027-01-01T00:00:00Z" } } },
    { name: "decision with max_age_days and no calibrated_at", entry: { endpoint: Decision, model: "d:one", calibration: { id: "c1", max_age_days: 7 } } },
    { name: "decision with a calibration date that is not a date", entry: { endpoint: Decision, model: "d:one", calibration: { id: "c1", expires_at: "soon" } } },
    { name: "embeddings with a rerank field", entry: { endpoint: Embedding, model: "e:one", high: 0.8 } },
    { name: "an unknown endpoint", entry: { endpoint: "speech", model: "s:one" } },
  ];
  test.each(rejected)("rejects $name", ({ entry }) => {
    expect(ExecutorSchema.safeParse(entry).success).toBe(false);
  });
});

describe("an aspect's chain", () => {
  test("a decision entry on an operation that allows it is accepted, and one on an aspect that does not is rejected", () => {
    const entry = { endpoint: Decision, model: "d:one" };
    expect(OperationsSettingsSchema.safeParse({ decisions: { executors: [entry, { endpoint: Chat }] } }).success).toBe(true);
    expect(OperationsSettingsSchema.safeParse({ summaries: { executors: [entry] } }).success).toBe(false);
  });
});

describe("decision json_mode", () => {
  const modes: { value: unknown; ok: boolean }[] = [
    { value: "auto", ok: true },
    { value: "structured", ok: true },
    { value: "plain", ok: true },
    { value: "markdown", ok: false },
    { value: 1, ok: false },
  ];
  test.each(modes)("request.json_mode $value: accepted is $ok", ({ value, ok }) => {
    expect(ExecutorSchema.safeParse({ endpoint: Decision, model: "d:one", request: { json_mode: value } }).success).toBe(ok);
  });
});

describe("the decision preset chain", () => {
  test.each(DECISION_PRESET_OPERATIONS)("%s: the strict settings schema accepts the chain, shadow on, floor, chat inherits", (id) => {
    const chain = decisionPresetChain(id, "d:one");
    expect(chain).toEqual([
      { endpoint: Decision, model: "d:one", min_confidence: DECISION_PRESET_CONFIDENCE, shadow: true },
      { endpoint: Chat, model: "inherit" },
    ]);
    const { aspect, operation } = OPERATIONS[id];
    expect(OperationsSettingsSchema.safeParse({ [aspect]: { operations: { [operation]: { executors: chain } } } }).success).toBe(true);
  });

  test("the four operations get a preset, every other one nothing", () => {
    expect(DECISION_PRESET_OPERATIONS).toHaveLength(4);
    const others = (Object.values(OPERATIONS) as { id: OperationId }[]).map((o) => o.id).filter((id) => !DECISION_PRESET_OPERATIONS.includes(id));
    expect(others.length).toBeGreaterThan(0);
    for (const id of others) {
      expect(decisionPresetChain(id, "d:one")).toEqual([]);
    }
  });
});
