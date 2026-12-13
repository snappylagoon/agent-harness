/**
 * The questions of a decision call (`/systemone`): typed builders over the generated OpenRouter shape.
 *
 * Three kinds are built: `noul` (a yes or no with a probability), `choice` (one of a closed list of labels) and `score` (a
 * whole number on a scale). A fourth, `box` (a bounding box in an image), is in the wire shape but not built: a request that
 * carries one is refused with a request error (`boxQuestionRefusal`).
 *
 * A built question keeps what the reader needs (the labels, the scale), so `readAnswer` can check the answer against the question
 * that was asked, not against what the model chose to say.
 */

import type { DecisionsRequest } from "@agent-harness/openrouter";

import { requestError } from "../bindings/Errors";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";

/** The wire spelling of the question kinds this layer builds. */
export const QuestionKind = {
  Noul: "noul",
  Choice: "choice",
  Score: "score",
} as const;
export type QuestionKind = (typeof QuestionKind)[keyof typeof QuestionKind];

/** The wire spelling of the kind that is in the shape and is not built. */
export const BOX_QUESTION = "box";

type WireQuestion = DecisionsRequest["questions"][string];

/** A question as asked: the wire value and what the answer is checked against. */
export type DecisionQuestion =
  | { readonly kind: typeof QuestionKind.Noul; readonly wire: WireQuestion }
  | { readonly kind: typeof QuestionKind.Choice; readonly labels: readonly string[]; readonly wire: WireQuestion }
  | { readonly kind: typeof QuestionKind.Score; readonly min: number; readonly max: number; readonly wire: WireQuestion };

/** A yes or no about the state. */
export function noulQuestion(text: string): DecisionQuestion {
  return { kind: QuestionKind.Noul, wire: { type: QuestionKind.Noul, instructions: text } };
}

/** One of `labels` (each distinct, at least two); a label is described by its own text. */
export function choiceQuestion(text: string, labels: readonly string[] | Readonly<Record<string, string>>): DecisionQuestion {
  const described: Record<string, string | null> = Array.isArray(labels)
    ? Object.fromEntries((labels as readonly string[]).map((label) => [label, null]))
    : { ...(labels as Readonly<Record<string, string>>) };
  const names = Object.keys(described);
  if (names.length < 2) {
    throw new RangeError("a choice question needs at least two labels");
  }
  return { kind: QuestionKind.Choice, labels: names, wire: { type: QuestionKind.Choice, instructions: text, criteria: described } };
}

/** A whole number from `min` to `max` (inclusive); the scale is sent as the criteria, one per level. */
export function scoreQuestion(text: string, min: number, max: number): DecisionQuestion {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min >= max || max - min > 100) {
    throw new RangeError("a score question needs whole numbers with min below max, at most 100 levels apart");
  }
  const levels = Array.from({ length: max - min + 1 }, (_, at) => String(min + at));
  return { kind: QuestionKind.Score, min, max, wire: { type: QuestionKind.Score, instructions: text, criteria: levels } };
}

/** The request for `questions` (by id) about `state`, to the model at `model`. */
export function decisionsRequest(options: {
  readonly model: string;
  readonly state: DecisionsRequest["state"];
  readonly questions: Readonly<Record<string, DecisionQuestion>>;
}): DecisionsRequest {
  return {
    model: options.model,
    state: options.state,
    questions: Object.fromEntries(Object.entries(options.questions).map(([id, question]) => [id, question.wire])),
  };
}

/** The request error for a request with a box question (not built here), or `null` when it has none. */
export function boxQuestionRefusal(request: Pick<DecisionsRequest, "questions">): AiCallError | null {
  const boxes = Object.entries(request.questions)
    .filter(([, question]) => question.type === BOX_QUESTION)
    .map(([id]) => id);
  return boxes.length === 0
    ? null
    : requestError(AiErrorCode.UnsupportedKind, `a box question is not served: ${boxes.join(", ")}`);
}
