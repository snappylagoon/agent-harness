import { describe, expect, test } from "bun:test";

import type { ExtractionsResult } from "@agent-harness/openrouter";

import { extractionsRequest, readExtractions, readField } from "@agent-harness/core/decisions/index";
import type { ExtractionField, FieldKind } from "@agent-harness/core/decisions/index";

type Answer = ExtractionsResult["answers"][string];
const answer = (value: Record<string, unknown>) => value as unknown as Answer;

describe("one row per field kind", () => {
  test.each([
    ["text", { type: "text", value: "hello" }, "hello"],
    ["number", { type: "number", value: 4.5 }, 4.5],
    ["date", { type: "date", value: "2026-01-31" }, "2026-01-31"],
    ["time", { type: "time", value: "09:30" }, "09:30"],
    ["datetime", { type: "datetime", value: "2026-01-31T09:30:00Z" }, "2026-01-31T09:30:00Z"],
    ["duration", { type: "duration", value: 90, unit: "minute" }, 90],
    ["list", { type: "list", value: ["a", "b"] }, ["a", "b"]],
    ["estimate", { type: "estimate", value: 12 }, 12],
    ["forecast", { type: "forecast", value: [1, 2, 3] }, [1, 2, 3]],
  ])("%s", (kind, wire, value) => {
    expect(readField({ type: kind } as ExtractionField, answer({ ...wire, confidence: 0.8, p_null: 0.1 }))).toEqual({
      status: "ok",
      kind: kind as FieldKind,
      value,
      confidence: 0.8,
      pNull: 0.1,
    });
  });

  test("a null value is the answer 'not in the text'", () => {
    expect(readField({ type: "number" }, answer({ type: "number", value: null }))).toMatchObject({ status: "ok", value: null });
  });
});

describe("what is invalid", () => {
  test.each([
    ["a value of the wrong type", { type: "number" }, { type: "number", value: "4" }],
    ["a malformed date", { type: "date" }, { type: "date", value: "31/01/2026" }],
    ["an answer of another kind", { type: "number" }, { type: "text", value: "4" }],
    ["a confidence above 1", { type: "text" }, { type: "text", value: "x", confidence: 3 }],
    ["a list with an object in it", { type: "list" }, { type: "list", value: [{}] }],
  ])("%s", (_name, field, wire) => {
    expect(readField(field as ExtractionField, answer(wire))).toMatchObject({ status: "invalid" });
  });
});

describe("the request and every field read by name", () => {
  const fields: ExtractionField[] = [
    { name: "due", type: "date", instructions: "the due date" },
    { name: "owner", type: "text" },
  ];

  test("the field list becomes the fields map", () => {
    expect(extractionsRequest({ model: "m", state: "text", fields, referenceDate: "2026-01-01" })).toEqual({
      model: "m",
      state: "text",
      fields: { due: { type: "date", instructions: "the due date" }, owner: { type: "text" } },
      reference_date: "2026-01-01",
    });
  });

  test("a field with no answer is invalid, the others are read", () => {
    const read = readExtractions(fields, {
      model: "m",
      usage: { input_tokens: 1, output_tokens: 1 },
      answers: { due: answer({ type: "date", value: "2026-02-01" }) },
    });
    expect(read["due"]).toMatchObject({ status: "ok", value: "2026-02-01" });
    expect(read["owner"]).toMatchObject({ status: "invalid" });
  });
});
