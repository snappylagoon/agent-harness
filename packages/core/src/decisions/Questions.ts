
import type { DecisionsRequest } from "@agent-harness/openrouter";

import { requestError } from "../bindings/Errors";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";

export const QuestionKind = {
  Noul: "noul",
  Choice: "choice",
  Score: "score",
} as const;
export type QuestionKind = (typeof QuestionKind)[keyof typeof QuestionKind];

export const BOX_QUESTION = "box";

type WireQuestion = DecisionsRequest["questions"][string];

export type DecisionQuestion =
  | { readonly kind: typeof QuestionKind.Noul; readonly wire: WireQuestion }
  | { readonly kind: typeof QuestionKind.Choice; readonly labels: readonly string[]; readonly wire: WireQuestion }
  | { readonly kind: typeof QuestionKind.Score; readonly min: number; readonly max: number; readonly wire: WireQuestion };

export function noulQuestion(text: string): DecisionQuestion {
  return { kind: QuestionKind.Noul, wire: { type: QuestionKind.Noul, instructions: text } };
}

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

export function scoreQuestion(text: string, min: number, max: number): DecisionQuestion {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min >= max || max - min > 100) {
    throw new RangeError("a score question needs whole numbers with min below max, at most 100 levels apart");
  }
  const levels = Array.from({ length: max - min + 1 }, (_, at) => String(min + at));
  return { kind: QuestionKind.Score, min, max, wire: { type: QuestionKind.Score, instructions: text, criteria: levels } };
}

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

export function boxQuestionRefusal(request: Pick<DecisionsRequest, "questions">): AiCallError | null {
  const boxes = Object.entries(request.questions)
    .filter(([, question]) => question.type === BOX_QUESTION)
    .map(([id]) => id);
  return boxes.length === 0
    ? null
    : requestError(AiErrorCode.UnsupportedKind, `a box question is not served: ${boxes.join(", ")}`);
}
