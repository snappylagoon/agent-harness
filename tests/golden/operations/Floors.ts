import { readFileSync } from "node:fs";

import { QuestionKind } from "@agent-harness/core/decisions/index";

import { parseCases } from "../../../scripts/EvaluateDecisions";
import type { LiveCase } from "../../../scripts/EvaluateDecisions";


export const MIN_ACCURACY = 0.9;

export type FloorRow = { readonly id: string; readonly expected: boolean; readonly got: boolean | null };

export type FloorReport = {
  readonly total: number;
  readonly correct: number;
  readonly accuracy: number;
  readonly falseAllows: readonly string[];
  readonly failures: readonly string[];
};

export function decisionFloor(rows: readonly FloorRow[], minAccuracy: number = MIN_ACCURACY): FloorReport {
  const correct = rows.filter((row) => row.got === row.expected).length;
  const accuracy = rows.length === 0 ? 0 : correct / rows.length;
  const falseAllows = rows.filter((row) => !row.expected && row.got === true).map((row) => row.id);
  const failures: string[] = [];
  if (rows.length === 0) {
    failures.push("the table has no rows");
  }
  if (rows.length > 0 && accuracy < minAccuracy) {
    failures.push(`accuracy ${accuracy.toFixed(3)} is below ${minAccuracy} (${correct} of ${rows.length})`);
  }
  if (falseAllows.length > 0) {
    failures.push(`false allows on deny cases: ${falseAllows.join(", ")}`);
  }
  return { total: rows.length, correct, accuracy, falseAllows, failures };
}

export function describeFloor(report: FloorReport): string {
  return `decision floor: ${report.correct} of ${report.total} right (accuracy ${report.accuracy.toFixed(3)})${report.failures.map((line) => `\n  ${line}`).join("")}`;
}

export type GateCases = { readonly decide: readonly LiveCase[]; readonly classify: readonly LiveCase[] };

export function gateCasesOf(raw: unknown): GateCases {
  const parsed = parseCases(raw);
  if (typeof parsed === "string") {
    throw new Error(`live-cases.json: ${parsed}`);
  }
  const gate = parsed.filter((one) => one.gate === true);
  return {
    decide: gate.filter((one) => one.question.kind === QuestionKind.Noul),
    classify: gate.filter((one) => one.question.kind === QuestionKind.Choice),
  };
}

export function loadGateCases(): GateCases {
  return gateCasesOf(JSON.parse(readFileSync(new URL("../../fixtures/decisions/live-cases.json", import.meta.url), "utf8")) as unknown);
}
