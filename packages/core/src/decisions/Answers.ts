/**
 * Reads one answer of a decision call against the question that was asked.
 *
 * The rule is one: an answer that does not say what the question needs is `invalid`, never repaired. A probability or a
 * confidence outside 0..1 or not a number, a label the question did not offer, an answer of another kind than the question, a
 * missing answer, and a missing confidence where the kind has no probability to take it from, all come back as `invalid` with a
 * reason. Nothing is coerced and nothing defaults to yes. A refusal is its own result: the provider declined that question.
 */

import type { DecisionsResult } from "@agent-harness/openrouter";

import { QuestionKind } from "./Questions";
import type { DecisionQuestion } from "./Questions";

type WireAnswer = DecisionsResult["answers"][string];

/** The wire spelling of the refusal answer. */
export const REFUSAL_ANSWER = "refusal";

/** A typed value with the confidence it is held with (0..1). */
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

/** Whether `value` is a probability: a finite number from 0 to 1. */
export function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * The confidence a set of probabilities gives: the largest one for a choice; `max(p, 1 - p)` for a lone noul probability (pass
 * it as a one-element array). `null` for no probabilities or one that is not a probability.
 */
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

/** The answer's own `confidence` when it carries one (checked), else `fallback`; `invalid` text when neither is a probability. */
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

/** Reads `answer` (the wire answer of the question's id, or `undefined` when the result has none) against `question`. */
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
