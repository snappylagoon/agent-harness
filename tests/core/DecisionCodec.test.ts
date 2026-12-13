import { describe, expect, test } from "bun:test";

import type { DecisionsResult } from "@agent-harness/openrouter";

import {
  boxQuestionRefusal,
  choiceQuestion,
  confidenceOf,
  decisionsRequest,
  noulQuestion,
  readAnswer,
  scoreQuestion,
} from "@agent-harness/core/decisions/index";

type Wire = DecisionsResult["answers"][string];
const wire = (value: Record<string, unknown>) => value as unknown as Wire;

const noul = noulQuestion("is it done?");
const choice = choiceQuestion("which?", ["a", "b", "c"]);
const score = scoreQuestion("how bad?", 1, 5);

describe("readAnswer: valid answers", () => {
  test.each([
    ["noul yes", noul, { type: "noul", noul: 0.9 }, { kind: "noul", value: true, probability: 0.9, confidence: 0.9 }],
    ["noul no", noul, { type: "noul", noul: 0.2 }, { kind: "noul", value: false, probability: 0.2, confidence: 0.8 }],
    ["noul undecided", noul, { type: "noul", noul: 0.5 }, { kind: "noul", value: null, probability: 0.5, confidence: 0.5 }],
    ["noul own confidence", noul, { type: "noul", noul: 0.9, confidence: 0.6 }, { kind: "noul", value: true, confidence: 0.6 }],
    ["choice with probabilities", choice, { type: "choice", choice: "b", probabilities: { a: 0.1, b: 0.7, c: 0.2 } }, { kind: "choice", label: "b", confidence: 0.7 }],
    ["choice with confidence only", choice, { type: "choice", choice: "a", confidence: 0.4 }, { kind: "choice", label: "a", confidence: 0.4 }],
    ["score", score, { type: "score", score: 4, confidence: 0.8 }, { kind: "score", value: 4, confidence: 0.8 }],
  ])("%s", (_name, question, answer, expected) => {
    expect(readAnswer(question, wire(answer))).toMatchObject({ status: "ok", answer: expected });
  });

  test("a refusal is its own result, for any question", () => {
    expect(readAnswer(noul, wire({ type: "refusal" }))).toEqual({ status: "refusal" });
    expect(readAnswer(score, wire({ type: "refusal" }))).toEqual({ status: "refusal" });
  });
});

describe("readAnswer: invalid answers are never coerced", () => {
  test.each([
    ["noul above 1", noul, { type: "noul", noul: 1.2 }],
    ["noul below 0", noul, { type: "noul", noul: -0.1 }],
    ["noul NaN", noul, { type: "noul", noul: Number.NaN }],
    ["noul confidence above 1", noul, { type: "noul", noul: 0.9, confidence: 2 }],
    ["choice label not offered", choice, { type: "choice", choice: "z", confidence: 0.9 }],
    ["choice probability for an unknown label", choice, { type: "choice", choice: "a", probabilities: { a: 0.5, z: 0.5 } }],
    ["choice probability above 1", choice, { type: "choice", choice: "a", probabilities: { a: 1.5 } }],
    ["choice with no probabilities and no confidence", choice, { type: "choice", choice: "a" }],
    ["score without confidence", score, { type: "score", score: 3 }],
    ["score above the scale", score, { type: "score", score: 6, confidence: 0.9 }],
    ["score below the scale", score, { type: "score", score: 0, confidence: 0.9 }],
    ["score NaN confidence", score, { type: "score", score: 3, confidence: Number.NaN }],
    ["an answer of another kind", noul, { type: "choice", choice: "a", confidence: 0.9 }],
    ["a box answer to a noul question", noul, { type: "box", box: { top: 0, left: 0, right: 1, bottom: 1 } }],
  ])("%s", (_name, question, answer) => {
    expect(readAnswer(question, wire(answer))).toMatchObject({ status: "invalid" });
  });

  test("no answer at all is invalid", () => {
    expect(readAnswer(noul, undefined)).toMatchObject({ status: "invalid" });
  });
});

describe("confidenceOf", () => {
  test.each([
    ["the largest probability of a choice", { a: 0.2, b: 0.8 }, 0.8],
    ["max(p, 1 - p) of a noul", [0.3], 0.7],
    ["a probability above 1", { a: 1.2 }, null],
    ["nothing", {}, null],
  ])("%s", (_name, input, expected) => {
    const got = confidenceOf(input as Record<string, number> | number[]);
    expected === null ? expect(got).toBeNull() : expect(got).toBeCloseTo(expected);
  });
});

describe("questions and the request", () => {
  test("builders put the text in instructions and keep what the reader checks", () => {
    expect(noul.wire).toMatchObject({ type: "noul", instructions: "is it done?" });
    expect(choice).toMatchObject({ labels: ["a", "b", "c"], wire: { type: "choice" } });
    expect(score).toMatchObject({ min: 1, max: 5, wire: { type: "score", criteria: ["1", "2", "3", "4", "5"] } });
  });

  test("a bad choice or scale is refused when it is built", () => {
    expect(() => choiceQuestion("x", ["only"])).toThrow(RangeError);
    expect(() => scoreQuestion("x", 3, 3)).toThrow(RangeError);
  });

  test("the request carries the wire questions by id", () => {
    const request = decisionsRequest({ model: "m", state: "s", questions: { one: noul } });
    expect(request).toEqual({ model: "m", state: "s", questions: { one: noul.wire } });
    expect(boxQuestionRefusal(request)).toBeNull();
  });

  test("a box question is refused with a request error", () => {
    const refusal = boxQuestionRefusal({ questions: { where: { type: "box", instructions: "find it" } } });
    expect(refusal).toMatchObject({ kind: "request", retryable: false });
  });
});
