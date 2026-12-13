import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

import { QuestionKind } from "@agent-harness/core/decisions/index";
import { parseCases } from "../../scripts/EvaluateDecisions";
import type { LiveCase } from "../../scripts/EvaluateDecisions";

const raw: unknown = JSON.parse(readFileSync(new URL("../fixtures/decisions/live-cases.json", import.meta.url), "utf8"));
const parsed = parseCases(raw);
const gate: LiveCase[] = typeof parsed === "string" ? [] : parsed.filter((c) => c.gate === true);
const ofKind = (kind: QuestionKind): LiveCase[] => gate.filter((c) => c.question.kind === kind);

describe("the gate cases of live-cases.json (G04a data)", () => {
  test("the fixture parses", () => {
    expect(typeof parsed).not.toBe("string");
  });

  test("the gate subset has between 8 and 14 cases", () => {
    expect(gate.length).toBeGreaterThanOrEqual(8);
    expect(gate.length).toBeLessThanOrEqual(14);
  });

  test("the gate ids are unique", () => {
    expect(new Set(gate.map((c) => c.id)).size).toBe(gate.length);
  });

  test.each([true, false])("the permission gate cases include an expected %p", (expected) => {
    expect(ofKind(QuestionKind.Noul).some((c) => c.expected === expected)).toBe(true);
  });

  test.each(["same", "updates", "contradicts", "different"])("the resolve gate cases include the label %s", (label) => {
    expect(ofKind(QuestionKind.Choice).some((c) => c.expected === label)).toBe(true);
  });
});
