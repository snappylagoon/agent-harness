import { assertNever } from "@agent-harness/client-sdk";

import type { ToolView } from "../../feed/Reducer";
import type { TurnView } from "../../feed/TurnView";
import { asArray, asDict, asString } from "../../lib/Json";
import type { Dict } from "../../lib/Json";
import type { AnswerDuration } from "../approvals/Approvals";


export const AskKind = { Approval: "approval", Question: "question" } as const;
export type AskKind = (typeof AskKind)[keyof typeof AskKind];

export const QUESTION_TOOL = "ask_user_question";

export const QuestionKind = { Choice: "choice", Path: "path" } as const;
export type QuestionKind = (typeof QuestionKind)[keyof typeof QuestionKind];
export const PathKind = { Folder: "folder", File: "file" } as const;
export type PathKind = (typeof PathKind)[keyof typeof PathKind];
export type PathParams = { readonly kind: PathKind; readonly title: string; readonly defaultPath: string };

export type AskOption = { readonly id: string; readonly title: string; readonly description: string };
export type AskQuestion = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly multiple: boolean;
  readonly required: boolean;
  readonly options: readonly AskOption[];
  readonly kind: QuestionKind;
  readonly path: PathParams | null;
};

type AskBase = { readonly askId: string; readonly callId: string; readonly turnId: string };
export type ApprovalAsk = AskBase & { readonly kind: typeof AskKind.Approval; readonly tool: string; readonly input: Dict };
export type QuestionAsk = AskBase & { readonly kind: typeof AskKind.Question; readonly title: string; readonly description: string; readonly questions: readonly AskQuestion[]; readonly linkChosenFolder?: false };
export type OpenAsk = ApprovalAsk | QuestionAsk;

const readOption = (raw: unknown): AskOption | null => {
  const option = asDict(raw);
  const id = asString(option["id"]);
  return id === "" ? null : { id, title: asString(option["title"], id), description: asString(option["description"]) };
};

const readPath = (raw: unknown): PathParams => {
  const params = asDict(raw);
  return { kind: params["kind"] === PathKind.File ? PathKind.File : PathKind.Folder, title: asString(params["title"]), defaultPath: asString(params["default_path"]) };
};

const readQuestion = (raw: unknown): AskQuestion | null => {
  const question = asDict(raw);
  const id = asString(question["id"]);
  if (id === "") {
    return null;
  }
  const kind = question["kind"] === QuestionKind.Path ? QuestionKind.Path : QuestionKind.Choice;
  return {
    kind,
    path: kind === QuestionKind.Path ? readPath(question["params"]) : null,
    id,
    title: asString(question["title"], id),
    description: asString(question["description"]),
    multiple: question["multiple"] === true,
    required: question["required"] !== false,
    options: asArray(question["options"]).flatMap((option) => readOption(option) ?? []),
  };
};

export function askOf(tool: ToolView, turnId: string): OpenAsk | null {
  if (tool.status !== "awaiting_approval") {
    return null;
  }
  const base = { callId: tool.callId, turnId };
  if (tool.name !== QUESTION_TOOL) {
    return { ...base, kind: AskKind.Approval, askId: tool.askId ?? `approve:${tool.toolUseId}`, tool: tool.name, input: tool.input };
  }
  return questionAskOf({ ...base, askId: tool.askId ?? `ask:${tool.toolUseId}` }, tool.input);
}

export function questionAskOf(base: AskBase, input: Dict): QuestionAsk {
  return {
    ...base,
    kind: AskKind.Question,
    title: asString(input["title"]),
    description: asString(input["description"]),
    questions: asArray(input["questions"]).flatMap((question) => readQuestion(question) ?? []),
  };
}

export function openAskOf(view: TurnView | undefined): OpenAsk | null {
  for (const part of view?.parts ?? []) {
    const tool = part.kind === "tool" ? view?.tools[part.callId] : undefined;
    const ask = tool === undefined ? null : askOf(tool, view?.turnId ?? "");
    if (ask !== null) {
      return ask;
    }
  }
  return null;
}


export const AnswerPhase = { Editing: "editing", Submitting: "submitting", Failed: "failed" } as const;
export type AnswerPhase = (typeof AnswerPhase)[keyof typeof AnswerPhase];

export type Choice = { readonly chosen: readonly string[]; readonly custom: string };
const NO_CHOICE: Choice = { chosen: [], custom: "" };

export type AnswerState = {
  readonly phase: AnswerPhase;
  readonly duration: AnswerDuration;
  readonly choices: Readonly<Record<string, Choice>>;
  readonly message: string | null;
};

export const START_ANSWER: AnswerState = { phase: AnswerPhase.Editing, duration: "once", choices: {}, message: null };

export const AnswerEventType = { Chose: "chose", Typed: "typed", Remember: "remember", Submit: "submit", Settled: "settled", Rejected: "rejected" } as const;
export type AnswerEvent =
  | { readonly type: typeof AnswerEventType.Chose; readonly question: string; readonly option: string; readonly multiple: boolean }
  | { readonly type: typeof AnswerEventType.Typed; readonly question: string; readonly text: string; readonly multiple?: boolean }
  | { readonly type: typeof AnswerEventType.Remember; readonly duration: AnswerDuration }
  | { readonly type: typeof AnswerEventType.Submit; readonly ready: boolean }
  | { readonly type: typeof AnswerEventType.Settled }
  | { readonly type: typeof AnswerEventType.Rejected; readonly message: string };

const choiceOf = (state: AnswerState, question: string): Choice => state.choices[question] ?? NO_CHOICE;
const withChoice = (state: AnswerState, question: string, choice: Choice): AnswerState => ({ ...state, phase: AnswerPhase.Editing, message: null, choices: { ...state.choices, [question]: choice } });

function edit(state: AnswerState, event: AnswerEvent): AnswerState {
  switch (event.type) {
    case AnswerEventType.Chose: {
      const now = choiceOf(state, event.question);
      const has = now.chosen.includes(event.option);
      const chosen = event.multiple ? (has ? now.chosen.filter((id) => id !== event.option) : [...now.chosen, event.option]) : has ? [] : [event.option];
      // A single-choice question takes one answer: an option, or the person's own.
      return withChoice(state, event.question, { chosen, custom: event.multiple || chosen.length === 0 ? now.custom : "" });
    }
    case AnswerEventType.Typed: {
      const now = choiceOf(state, event.question);
      const single = event.multiple === false && event.text.trim() !== "";
      return withChoice(state, event.question, { chosen: single ? [] : now.chosen, custom: event.text });
    }
    case AnswerEventType.Remember:
      return { ...state, phase: AnswerPhase.Editing, message: null, duration: event.duration };
    case AnswerEventType.Submit:
      return event.ready ? { ...state, phase: AnswerPhase.Submitting, message: null } : state;
    case AnswerEventType.Settled:
    case AnswerEventType.Rejected:
      return state;
    default:
      return assertNever(event, "answer event");
  }
}

export function reduceAnswer(state: AnswerState, event: AnswerEvent): AnswerState {
  switch (state.phase) {
    case AnswerPhase.Editing:
    case AnswerPhase.Failed:
      return edit(state, event);
    case AnswerPhase.Submitting:
      if (event.type === AnswerEventType.Settled) {
        return { ...state, phase: AnswerPhase.Editing };
      }
      return event.type === AnswerEventType.Rejected ? { ...state, phase: AnswerPhase.Failed, message: event.message } : state;
    default:
      return assertNever(state.phase, "answer phase");
  }
}

export function questionAnswered(question: AskQuestion, state: AnswerState): boolean {
  const choice = choiceOf(state, question.id);
  return !question.required || question.kind === QuestionKind.Path || choice.chosen.length > 0 || choice.custom.trim() !== "";
}

export function readyToAnswer(ask: OpenAsk, state: AnswerState): boolean {
  switch (ask.kind) {
    case AskKind.Approval:
      return true;
    case AskKind.Question:
      return ask.questions.every((question) => questionAnswered(question, state));
    default:
      return assertNever(ask, "ask kind");
  }
}

export type Reply = { readonly questionId: string; readonly chosen: readonly string[]; readonly custom?: string };

export function repliesOf(ask: QuestionAsk, state: AnswerState): readonly Reply[] {
  return ask.questions.flatMap((question): Reply[] => {
    const choice = choiceOf(state, question.id);
    const custom = choice.custom.trim();
    return choice.chosen.length === 0 && custom === "" ? [] : [{ questionId: question.id, chosen: choice.chosen, ...(custom === "" ? {} : { custom }) }];
  });
}

export const choiceFor = choiceOf;
