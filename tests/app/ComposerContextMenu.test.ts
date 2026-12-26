import { describe, expect, test } from "bun:test";

import {
  AnswerEventType,
  AnswerPhase,
  AskKind,
  QUESTION_TOOL,
  START_ANSWER,
  askOf,
  openAskOf,
  readyToAnswer,
  reduceAnswer,
  repliesOf,
} from "@agent-harness/app/features/chat/ComposerContextMenuAsk";
import type { AnswerEvent, AnswerState, OpenAsk, QuestionAsk } from "@agent-harness/app/features/chat/ComposerContextMenuAsk";
import { MENU_IDLE, MenuEventType, MenuKind, heldOfMenu, reduceMenu, showsPicker } from "@agent-harness/app/features/chat/ComposerContextMenuState";
import type { MenuEvent, MenuState } from "@agent-harness/app/features/chat/ComposerContextMenuState";
import { answersOf } from "@agent-harness/app/features/chat/TurnPartToolAsks";
import type { ToolView } from "@agent-harness/app/feed/Reducer";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";


const tool = (over: Partial<ToolView>): ToolView => ({ callId: "c1", toolUseId: "u1", name: "write_note", input: {}, status: "awaiting_approval", output: null, isError: false, askId: undefined, access: undefined, decidedBy: undefined, reason: undefined, ...over });
const QUESTIONS = {
  title: "Which one?",
  description: "to go on",
  questions: [
    { id: "q1", title: "Color", options: [{ id: "red", title: "Red" }, { id: "blue", title: "Blue" }] },
    { id: "q2", title: "Sizes", multiple: true, required: false, options: [{ id: "s", title: "S" }, { id: "m", title: "M" }] },
  ],
};
const approval: OpenAsk = { kind: AskKind.Approval, askId: "approve:u1", callId: "c1", turnId: "t1", tool: "write_note", input: {} };
const question = askOf(tool({ name: QUESTION_TOOL, input: QUESTIONS }), "t1") as QuestionAsk;

describe("the menu holds one thing: an ask, or the picker opened over it", () => {
  const picker: MenuState = { kind: MenuKind.Picker, over: null };
  const asked: MenuState = { kind: MenuKind.Approval, askId: "approve:u1" };
  const over: MenuState = { kind: MenuKind.Picker, over: { kind: MenuKind.Approval, askId: "approve:u1" } };
  test.each<[string, MenuState, MenuEvent, MenuState]>([
    ["idle, an approval is raised", MENU_IDLE, { type: MenuEventType.AskRaised, ask: approval }, asked],
    ["idle, a question is raised", MENU_IDLE, { type: MenuEventType.AskRaised, ask: question }, { kind: MenuKind.Question, askId: "ask:u1" }],
    ["the picker in use, an ask is raised: it waits behind the picker", picker, { type: MenuEventType.AskRaised, ask: approval }, over],
    ["an ask, the picker opens over it", asked, { type: MenuEventType.PickerOpened }, over],
    ["the picker over an ask, it closes: the ask returns", over, { type: MenuEventType.PickerClosed }, asked],
    ["an ask, the picker closes though it was never open: nothing changes", asked, { type: MenuEventType.PickerClosed }, asked],
    ["an ask, it is answered", asked, { type: MenuEventType.AskResolved }, MENU_IDLE],
    ["the picker over an ask, the ask is answered elsewhere: the picker stays, nothing returns", over, { type: MenuEventType.AskResolved }, picker],
    ["idle, the picker opens", MENU_IDLE, { type: MenuEventType.PickerOpened }, picker],
    ["the picker opens again: nothing changes", over, { type: MenuEventType.PickerOpened }, over],
    ["the picker, it closes", picker, { type: MenuEventType.PickerClosed }, MENU_IDLE],
    ["idle, an ask is resolved that was never raised", MENU_IDLE, { type: MenuEventType.AskResolved }, MENU_IDLE],
  ])("%s", (_name, from, event, to) => {
    expect(reduceMenu(from, event)).toEqual(to);
  });

  test("only the picker's state draws the picker, and the ask set aside is still held", () => {
    expect([MENU_IDLE, picker, over, asked].map(showsPicker)).toEqual([false, true, true, false]);
    expect([MENU_IDLE, picker, over, asked].map((state) => heldOfMenu(state)?.askId ?? null)).toEqual([null, null, "approve:u1", "approve:u1"]);
  });
});

describe("the ask a turn waits on", () => {
  test.each<[string, Partial<ToolView>, OpenAsk | null]>([
    ["a tool that waits for a yes", {}, { ...approval, askId: "approve:u1" }],
    ["the id the feed gave it", { askId: "approve:other" }, { ...approval, askId: "approve:other" }],
    ["a call that is running", { status: "running" }, null],
    ["a call that was denied", { status: "denied" }, null],
  ])("%s", (_name, over, expected) => {
    expect(askOf(tool(over), "t1")).toEqual(expected);
  });

  test("ask_user_question is a question: its questions are read, the options and flags defaulted", () => {
    expect(question.kind).toBe(AskKind.Question);
    expect(question.askId).toBe("ask:u1");
    expect(question.questions.map((one) => [one.id, one.multiple, one.required, one.options.length])).toEqual([["q1", false, true, 2], ["q2", true, false, 2]]);
  });

  test("a live turn: the ask.requested event names the ask and the question call waits", () => {
    const call = { callId: "c1", toolUseId: "u1", name: QUESTION_TOOL, input: QUESTIONS, state: "awaiting_reply" };
    const live = [
      { seq: 1, kind: FeedKind.toolCallsRequested, calls: [{ ...call, state: "pending" }] },
      { seq: 2, kind: FeedKind.askRequested, ask: { id: "ask:given" }, call },
    ].reduce((state, event) => reduceFeed(state, { e: event }), emptyLiveTurn("hi", "t1"));
    expect(live.state).toBe("awaiting_input");
    expect(openAskOf(viewOfLive(live, "t1"))).toMatchObject({ kind: AskKind.Question, askId: "ask:given", turnId: "t1" });
    const answered = reduceFeed(live, { e: { seq: 3, kind: FeedKind.askAnswered, ask: { id: "ask:given" }, call: { ...call, state: "replied" }, answer: {} } });
    expect(openAskOf(viewOfLive(answered, "t1"))).toBeNull();
  });
});

describe("answering: editing, submitting, failed", () => {
  const edited = (events: readonly AnswerEvent[], from: AnswerState = START_ANSWER): AnswerState => events.reduce(reduceAnswer, from);
  const chose = (questionId: string, option: string, multiple = false): AnswerEvent => ({ type: AnswerEventType.Chose, question: questionId, option, multiple });

  test.each<[string, readonly AnswerEvent[], string, readonly string[]]>([
    ["one choice", [chose("q1", "red")], "q1", ["red"]],
    ["a single choice is replaced by the next", [chose("q1", "red"), chose("q1", "blue")], "q1", ["blue"]],
    ["the same one again clears it", [chose("q1", "red"), chose("q1", "red")], "q1", []],
    ["several choices add up when the question allows", [chose("q2", "s", true), chose("q2", "m", true)], "q2", ["s", "m"]],
    ["and one is taken back", [chose("q2", "s", true), chose("q2", "m", true), chose("q2", "s", true)], "q2", ["m"]],
  ])("%s", (_name, events, questionId, chosen) => {
    expect(edited(events).choices[questionId]?.chosen ?? []).toEqual(chosen);
  });

  test.each<[string, AnswerState, AnswerEvent, AnswerPhase]>([
    ["submit when ready", START_ANSWER, { type: AnswerEventType.Submit, ready: true }, AnswerPhase.Submitting],
    ["submit when not ready: nothing", START_ANSWER, { type: AnswerEventType.Submit, ready: false }, AnswerPhase.Editing],
    ["a rejection", { ...START_ANSWER, phase: AnswerPhase.Submitting }, { type: AnswerEventType.Rejected, message: "no" }, AnswerPhase.Failed],
    ["settled", { ...START_ANSWER, phase: AnswerPhase.Submitting }, { type: AnswerEventType.Settled }, AnswerPhase.Editing],
    ["an edit while it is on its way: ignored", { ...START_ANSWER, phase: AnswerPhase.Submitting }, chose("q1", "red"), AnswerPhase.Submitting],
    ["an edit after a failure goes back to editing", { ...START_ANSWER, phase: AnswerPhase.Failed, message: "no" }, chose("q1", "red"), AnswerPhase.Editing],
    ["submit again after a failure", { ...START_ANSWER, phase: AnswerPhase.Failed, message: "no" }, { type: AnswerEventType.Submit, ready: true }, AnswerPhase.Submitting],
  ])("%s", (_name, from, event, phase) => {
    const next = reduceAnswer(from, event);
    expect(next.phase).toBe(phase);
    expect(next.message === null).toBe(phase !== AnswerPhase.Failed);
  });

  test("a failure keeps what was picked", () => {
    const failed = edited([chose("q1", "red"), { type: AnswerEventType.Submit, ready: true }, { type: AnswerEventType.Rejected, message: "offline" }]);
    expect(failed).toMatchObject({ phase: AnswerPhase.Failed, message: "offline" });
    expect(failed.choices["q1"]?.chosen).toEqual(["red"]);
  });

  test.each<[string, readonly AnswerEvent[], boolean]>([
    ["nothing answered: a required question blocks", [], false],
    ["a choice answers it", [chose("q1", "red")], true],
    ["so does the person's own text", [{ type: AnswerEventType.Typed, question: "q1", text: "green" }], true],
    ["blank text does not", [{ type: AnswerEventType.Typed, question: "q1", text: "   " }], false],
  ])("ready: %s", (_name, events, ready) => {
    expect(readyToAnswer(question, edited(events))).toBe(ready);
  });

  test("an approval is always ready, and replies leave out a question nobody touched", () => {
    expect(readyToAnswer(approval, START_ANSWER)).toBe(true);
    expect(repliesOf(question, edited([chose("q1", "red"), { type: AnswerEventType.Typed, question: "q1", text: " why not " }]))).toEqual([{ questionId: "q1", chosen: ["red"], custom: "why not" }]);
  });

  test.each<[string, readonly AnswerEvent[], readonly string[], string]>([
    ["typing after a choice drops the choice", [chose("q1", "red"), { type: AnswerEventType.Typed, question: "q1", text: "green", multiple: false }], [], "green"],
    ["choosing after typing drops the text", [{ type: AnswerEventType.Typed, question: "q1", text: "green", multiple: false }, chose("q1", "red")], ["red"], ""],
    ["a multiple question keeps both", [chose("q1", "red", true), { type: AnswerEventType.Typed, question: "q1", text: "green", multiple: true }], ["red"], "green"],
  ])("a single answer: %s", (_name, events, chosen, custom) => {
    expect(edited(events).choices["q1"]).toEqual({ chosen, custom });
  });
});

describe("the small version in the tool's trace", () => {
  test.each<[string, string | null, readonly { question: string; line: string }[] | null]>([
    ["no output yet", null, null],
    ["not JSON", "plain", null],
    ["a choice, some words and a skipped question", JSON.stringify({ outcome: "answered", answers: [{ question: "Color", chosen: [{ id: "red", title: "Red" }], custom: "dark" }, { question: "Sizes", skipped: true }] }), [{ question: "Color", line: "Red, dark" }, { question: "Sizes", line: "skipped" }]],
    ["declined", JSON.stringify({ outcome: "declined", reason: "busy" }), [{ question: "Declined", line: "busy" }]],
    ["expired", JSON.stringify({ outcome: "expired", seconds: 30 }), [{ question: "Timed out", line: "no answer after 30s; proceeding with a recommendation" }]],
  ])("%s", (_name, output, expected) => {
    expect(answersOf(output)).toEqual(expected);
  });
});
