
import type { DecisionsResult } from "@agent-harness/openrouter";

import { QuestionKind } from "./Questions";
import type { DecisionQuestion } from "./Questions";

type WireAnswer = DecisionsResult["answers"][string];

export const REFUSAL_ANSWER = "refusal";

export type DecisionValue =
  | { readonly kind: typeof QuestionKind.Noul; readonly value: boolean | null; readonly probability: number; readonly confidence: number }
  | {
      readonly kind: typeof QuestionKind.Choice;
      readonly label: string;
      readonly probabilities: Readonly<Record<string, number>>;
      readonly confidence: number;
    }
  | { readonly kind: typeof QuestionKind.Score; readonly value: number; readonly confidence: number };

export type DecisionReading =
  | { readonly status: "ok"; readonly answer: DecisionValue }
  | { readonly status: "refusal" }
  | { readonly status: "invalid"; readonly reason: string };

function invalid(reason: string): DecisionReading {
  return { status: "invalid", reason };
}

export function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function confidenceOf(probabilities: Readonly<Record<string, number>> | readonly number[]): number | null {
  const values = Array.isArray(probabilities) ? (probabilities as readonly number[]) : Object.values(probabilities as Record<string, number>);
  if (values.length === 0 || !values.every(isProbability)) {
    return null;
  }
  if (Array.isArray(probabilities)) {
    return values.length === 1 ? Math.max(values[0] as number, 1 - (values[0] as number)) : Math.max(...values);
  }
  return Math.max(...values);
}

function confidenceFrom(answer: Readonly<Record<string, unknown>>, fallback: number | null): number | string {
  if (answer.confidence !== undefined) {
    return isProbability(answer.confidence) ? answer.confidence : `confidence ${String(answer.confidence)} is not between 0 and 1`;
  }
  return fallback ?? "no confidence";
}

function readProbabilities(raw: unknown, labels: readonly string[] | null): Record<string, number> | string | null {
  if (raw === undefined) {
    return null;
  }
  if (typeof raw !== "object" || raw === null) {
    return "probabilities is not a map";
  }
  const map = raw as Record<string, unknown>;
  for (const [label, probability] of Object.entries(map)) {
    if (labels !== null && !labels.includes(label)) {
      return `probability for '${label}', which the question did not offer`;
    }
    if (!isProbability(probability)) {
      return `probability for '${label}' is ${String(probability)}, not between 0 and 1`;
    }
  }
  return map as Record<string, number>;
}

export function readAnswer(question: DecisionQuestion, answer: WireAnswer | undefined): DecisionReading {
  if (answer === undefined || answer === null) {
    return invalid("no answer for the question");
  }
  const wire = answer as { readonly type: string } & Record<string, unknown>;
  if (wire.type === REFUSAL_ANSWER) {
    return { status: "refusal" };
  }
  if (wire.type !== question.kind) {
    return invalid(`a ${String(wire.type)} answer to a ${question.kind} question`);
  }
  if (question.kind === QuestionKind.Noul) {
    const probability = wire["noul"];
    if (!isProbability(probability)) {
      return invalid(`noul ${String(probability)} is not a probability between 0 and 1`);
    }
    const confidence = confidenceFrom(wire, confidenceOf([probability]));
    if (typeof confidence === "string") {
      return invalid(confidence);
    }
    const value = probability > 0.5 ? true : probability < 0.5 ? false : null;
    return { status: "ok", answer: { kind: QuestionKind.Noul, value, probability, confidence } };
  }
  if (question.kind === QuestionKind.Choice) {
    const label = wire["choice"];
    if (typeof label !== "string" || !question.labels.includes(label)) {
      return invalid(`choice ${JSON.stringify(label)} is not one of the question's labels`);
    }
    const probabilities = readProbabilities(wire["probabilities"], question.labels);
    if (typeof probabilities === "string") {
      return invalid(probabilities);
    }
    const confidence = confidenceFrom(wire, probabilities === null ? null : confidenceOf(probabilities));
    if (typeof confidence === "string") {
      return invalid(confidence);
    }
    return { status: "ok", answer: { kind: QuestionKind.Choice, label, probabilities: probabilities ?? {}, confidence } };
  }
  const value = wire["score"];
  if (typeof value !== "number" || !Number.isFinite(value) || value < question.min || value > question.max) {
    return invalid(`score ${String(value)} is not a number from ${question.min} to ${question.max}`);
  }
  const probabilities = readProbabilities(wire["probabilities"], null);
  if (typeof probabilities === "string") {
    return invalid(probabilities);
  }
  const confidence = confidenceFrom(wire, null);
  if (typeof confidence === "string") {
    return invalid(`a score ${confidence}`);
  }
  return { status: "ok", answer: { kind: QuestionKind.Score, value, confidence } };
}
