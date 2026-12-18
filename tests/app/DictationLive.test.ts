import { describe, expect, test } from "bun:test";
import { insertPhraseAt, mapSpan, resolveTranscriptCommit, CommitKind, type DraftEdit, type Span } from "@agent-harness/app/features/dictation/Commit";
import {
  DictationEffectKind as E, DictationEventKind as K, DictationPhase as P, LiveMode, interimOf, reduceDictation, restOfFinal, type DictationEffect, type DictationEvent, type DictationState,
} from "@agent-harness/app/features/dictation/DictationState";

const live = (extra: object = {}): DictationState => ({ phase: P.Listening, run: 5, mode: LiveMode.Live, committed: null, delivered: "", interim: "", ...extra }) as DictationState;
const liveStopping = (extra: object = {}): DictationState => ({ ...live(extra), phase: P.Stopping }) as DictationState;
const ev = (kind: DictationEvent["kind"], extra: object = {}) => ({ kind, run: 5, ...extra }) as DictationEvent;
const edit = (start: number, deleted: number, inserted: number): DraftEdit => ({ start, deleted, inserted });

describe("Live reducer rows", () => {
  test("Phrase inserts at the span end and clears the interim; the span moves only when the owner answers", () => {
    const span = { start: 2, end: 6 };
    const result = reduceDictation(live({ committed: span, delivered: "abcd", interim: "ef" }), ev(K.Phrase, { text: " gh " }));
    expect(result.effects).toEqual([{ kind: E.InsertPhrase, text: "gh", at: span }]);
    expect(result.state).toMatchObject({ committed: span, delivered: "abcdgh", interim: "" });
  });
  test("an empty phrase inserts nothing", () => {
    expect(reduceDictation(live(), ev(K.Phrase, { text: "  " })).effects).toEqual([]);
  });
  test("PhraseInserted keeps the first start and takes the new end", () => {
    const first = reduceDictation(live(), ev(K.PhraseInserted, { start: 3, end: 8 })).state;
    expect(first).toMatchObject({ committed: { start: 3, end: 8 } });
    expect(reduceDictation(first, ev(K.PhraseInserted, { start: 8, end: 14 })).state).toMatchObject({ committed: { start: 3, end: 14 } });
  });
  test.each([
    ["Listening", live()],
    ["Stopping", liveStopping()],
  ] as [string, DictationState][])("DraftEdited maps the span in %s", (_n, state) => {
    const withSpan = { ...state, committed: { start: 4, end: 9 } } as DictationState;
    expect(reduceDictation(withSpan, ev(K.DraftEdited, { edit: edit(0, 0, 2) })).state).toMatchObject({ committed: { start: 6, end: 11 } });
  });
  test("Partial sets the interim in Live and is ignored in Buffer; interimOf reads it", () => {
    const state = reduceDictation(live(), ev(K.Partial, { text: "hel" })).state;
    expect(interimOf(state)).toBe("hel");
    const buffer: DictationState = { phase: P.Listening, run: 5, mode: LiveMode.Buffer, queuedPhrases: [], delivered: "" };
    expect(reduceDictation(buffer, ev(K.Partial, { text: "hel" })).state).toBe(buffer);
    expect(interimOf(buffer)).toBe("");
  });
  test("a Partial of another run is ignored", () => {
    const state = live({ interim: "a" });
    expect(reduceDictation(state, { kind: K.Partial, run: 4, text: "old" }).state).toBe(state);
  });
  test.each([
    ["Phrase", ev(K.Phrase, { text: "done" })],
    ["Stop", ev(K.Stop)],
    ["Cancel", ev(K.Cancel)],
    ["DeviceLost", ev(K.DeviceLost)],
    ["Interrupted", ev(K.Interrupted)],
  ])("%s leaves no interim text", (_n, event) => {
    expect(interimOf(reduceDictation(live({ interim: "open" }), event).state)).toBe("");
  });
  test("a Partial never enters the delivered text or an effect", () => {
    const result = reduceDictation(live({ delivered: "abc" }), ev(K.Partial, { text: "xyz" }));
    expect(result.effects).toEqual([]);
    expect(result.state).toMatchObject({ delivered: "abc", interim: "xyz" });
  });
  test.each([[K.DraftCleared], [K.DraftSessionChanged]])("%s turns Live into Buffer and keeps what was delivered", (kind) => {
    expect(reduceDictation(live({ committed: { start: 0, end: 3 }, delivered: "abc" }), ev(kind)).state).toEqual({ phase: P.Listening, run: 5, mode: LiveMode.Buffer, queuedPhrases: [], delivered: "abc" });
    expect(reduceDictation(liveStopping({ delivered: "abc" }), ev(kind)).state).toMatchObject({ phase: P.Stopping, mode: LiveMode.Buffer, delivered: "abc" });
  });
  test("after a fall back to Buffer the Final commits only the rest", () => {
    const buffer = reduceDictation(live({ delivered: "hello" }), ev(K.DraftCleared)).state;
    const stopping = reduceDictation(buffer, ev(K.Stop)).state;
    expect(reduceDictation(stopping, ev(K.Final, { text: "hello world" })).effects).toEqual([{ kind: E.Commit, text: "world", queued: [], span: null }]);
  });
  test("Stop keeps the span and clears the interim", () => {
    expect(reduceDictation(live({ committed: { start: 1, end: 2 }, delivered: "a", interim: "b" }), ev(K.Stop)).state).toEqual({ ...liveStopping({ committed: { start: 1, end: 2 }, delivered: "a" }) });
  });
  test("Cancel goes Idle with no effect: the inserted text stays", () => {
    const result = reduceDictation(live({ committed: { start: 0, end: 5 }, delivered: "hello" }), { kind: K.Cancel });
    expect(result.state).toEqual({ phase: P.Idle, lastRun: 5 });
    expect(result.effects).toEqual([]);
  });
  test.each([
    ["all inserted", "one two", "one two", []],
    ["a rest", "one two three", "one two", [{ kind: E.Commit, text: "three", queued: [], span: { start: 0, end: 7 } }]],
    ["nothing inserted", "one", "", [{ kind: E.Commit, text: "one", queued: [], span: { start: 0, end: 0 } }]],
    ["the engine changed an earlier phrase", "won two", "one two", []],
  ] as [string, string, string, DictationEffect[]][])("Final, %s", (_n, final, delivered, effects) => {
    const result = reduceDictation(liveStopping({ delivered, committed: { start: 0, end: delivered.length } }), ev(K.Final, { text: final }));
    expect(result.effects).toEqual(effects);
    expect(result.state).toEqual({ phase: P.Idle, lastRun: 5 });
  });
});

describe("restOfFinal", () => {
  test.each([
    ["", "", ""], ["x y", "", "x y"], ["你好世界", "你好", "世界"], ["Hello, world.", "Hello,world.", ""], ["Hello, world. Next", "Hello,world.", "Next"], ["ab", "abc", ""],
  ])("%j after %j is %j", (final, delivered, rest) => {
    expect(restOfFinal(final, delivered)).toBe(rest);
  });
});

describe("mapSpan", () => {
  const span: Span = { start: 4, end: 9 };
  test.each([
    ["before the span", edit(0, 0, 2), { start: 6, end: 11 }],
    ["deleting before the span", edit(0, 2, 0), { start: 2, end: 7 }],
    ["at the span start", edit(4, 0, 1), { start: 5, end: 10 }],
    ["at the span end", edit(9, 0, 3), span],
    ["after the span", edit(12, 1, 1), span],
    ["inside the span", edit(5, 1, 3), { start: 4, end: 11 }],
    ["across the span end", edit(7, 4, 1), { start: 4, end: 8 }],
    ["across the span start", edit(2, 4, 0), { start: 2, end: 5 }],
  ] as [string, DraftEdit, Span][])("%s", (_n, e, expected) => {
    expect(mapSpan(span, e)).toEqual(expected);
  });
});

// The owner of the draft, as the app does it: the first phrase goes at the caret, the next ones at the end of the span, the rest of the final after it.
function runLive(draft: string, caret: number, phrases: string[], finalText: string): string {
  let state: DictationState = live();
  let text = draft;
  const apply = (effect: DictationEffect): void => {
    if (effect.kind === E.InsertPhrase || effect.kind === E.Commit) {
      const span = effect.kind === E.InsertPhrase ? effect.at : effect.span;
      const result = insertPhraseAt(text, span?.end ?? caret, effect.text);
      text = result.draft;
      state = reduceDictation(state, ev(K.PhraseInserted, { start: result.start, end: result.end })).state;
    }
  };
  for (const phrase of phrases) {
    const result = reduceDictation(state, ev(K.Phrase, { text: phrase }));
    state = result.state;
    result.effects.forEach(apply);
  }
  state = reduceDictation(state, ev(K.Stop)).state;
  reduceDictation(state, ev(K.Final, { text: finalText })).effects.forEach(apply);
  return text;
}

describe("Live equals one commit of the final text when the person edits nothing", () => {
  test.each([
    ["words", "", 0, ["Hello", "world", "again"], "Hello world again"],
    ["punctuation", "", 0, ["Hello,", "world.", "Next"], "Hello, world. Next"],
    ["a mark as its own phrase", "", 0, ["Hello", ",", "there"], "Hello, there"],
    ["CJK", "", 0, ["你好", "世界"], "你好世界"],
    ["opening and closing marks", "", 0, ["He said (", "hello", ") and left"], "He said (hello) and left"],
    ["inside a draft", "start end", 5, ["one", "two"], "one two"],
    ["a rest only in the final", "", 0, ["one", "two"], "one two three"],
    ["after a space", "go ", 3, ["now", "please"], "now please"],
    ["before text", "tail", 0, ["head", "more"], "head more"],
  ] as [string, string, number, string[], string][])("%s", (_n, draft, caret, phrases, finalText) => {
    const oracle = resolveTranscriptCommit({ draft, caret, edits: [], text: finalText, sessionChanged: false });
    expect(oracle.kind).toBe(CommitKind.Insert);
    expect(runLive(draft, caret, phrases, finalText)).toBe(oracle.kind === CommitKind.Insert ? oracle.draft : "");
  });
});
