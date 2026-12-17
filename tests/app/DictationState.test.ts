import { describe, expect, test } from "bun:test";
import {
  canCancel, canRetry, canStart, canStop, DictationEffectKind, DictationErrorReason as R, DictationEventKind as K, DictationPhase as P, HostFailure,
  initialDictation, isBusy, LiveMode, NO_SPEECH_CLEAR_MS, reduceDictation, type DictationEvent, type DictationState,
} from "@agent-harness/app/features/dictation/DictationState";

const idle: DictationState = { phase: P.Idle, lastRun: 4 };
const preparing: DictationState = { phase: P.Preparing, run: 5 };
const listening: DictationState = { phase: P.Listening, run: 5, mode: LiveMode.Buffer, queuedPhrases: ["a"], delivered: "" };
const stopping: DictationState = { phase: P.Stopping, run: 5, mode: LiveMode.Buffer, queuedPhrases: ["a", "b"], delivered: "" };
const err = (reason: R, retryable = false, detail: string | null = null): DictationState => ({ phase: P.Error, run: 5, reason, retryable, detail });
const ev = (kind: DictationEvent["kind"], extra: object = {}) => ({ kind, run: 5, ...extra }) as DictationEvent;

describe("transition table", () => {
  test.each([
    ["Idle+Start", idle, { kind: K.Start }, { phase: P.Preparing, run: 5 }],
    ["Preparing+PermissionDenied", preparing, ev(K.PermissionDenied), err(R.Microphone)],
    ["Preparing+ModelMissing", preparing, ev(K.ModelMissing), err(R.ModelMissing)],
    ["Preparing+EngineFailed", preparing, ev(K.EngineFailed), err(R.Engine)],
    ["Preparing+Ready", preparing, ev(K.Ready), { phase: P.Listening, run: 5, mode: LiveMode.Buffer, queuedPhrases: [], delivered: "" }],
    ["Preparing+Ready live", preparing, ev(K.Ready, { mode: LiveMode.Live }), { phase: P.Listening, run: 5, mode: LiveMode.Live, committed: null, delivered: "", interim: "" }],
    ["Preparing+Stop", preparing, ev(K.Stop), { phase: P.Stopping, run: 5, mode: LiveMode.Buffer, queuedPhrases: [], delivered: "" }],
    ["Listening+Phrase", listening, ev(K.Phrase, { text: "b" }), { phase: P.Listening, run: 5, mode: LiveMode.Buffer, queuedPhrases: ["a", "b"], delivered: "" }],
    ["Listening+Stop", listening, ev(K.Stop), { phase: P.Stopping, run: 5, mode: LiveMode.Buffer, queuedPhrases: ["a"], delivered: "" }],
    ["Listening+Cancel", listening, { kind: K.Cancel }, { phase: P.Idle, lastRun: 5 }],
    ["Listening+DeviceLost", listening, ev(K.DeviceLost), err(R.DeviceLost)],
    ["Listening+HostFailed engine", listening, ev(K.HostFailed, { failure: HostFailure.EngineStopped }), err(R.EngineStopped)],
    ["Listening+HostFailed engine with its cause", listening, ev(K.HostFailed, { failure: HostFailure.EngineStopped, detail: "no provider 'local'" }), err(R.EngineStopped, false, "no provider 'local'")],
    ["Stopping+HostFailed engine with its cause", stopping, ev(K.HostFailed, { failure: HostFailure.EngineStopped, detail: "dll load failed" }), err(R.EngineStopped, false, "dll load failed")],
    ["HostFailed remote drops the cause (a provider text is not shown)", listening, ev(K.HostFailed, { failure: HostFailure.Remote, detail: "http 500" }), err(R.Remote)],
    ["Listening+HostFailed model", listening, ev(K.HostFailed, { failure: HostFailure.ModelMissing }), err(R.ModelMissing)],
    ["Listening+HostFailed backpressure", listening, ev(K.HostFailed, { failure: HostFailure.Backpressure }), err(R.Backpressure)],
    ["Listening+HostFailed remote", listening, ev(K.HostFailed, { failure: HostFailure.Remote }), err(R.Remote)],
    ["Listening+HostFailed unknown", listening, ev(K.HostFailed, { failure: HostFailure.Unknown }), err(R.Interrupted)],
    ["Stopping+HostFailed engine", stopping, ev(K.HostFailed, { failure: HostFailure.EngineStopped }), err(R.EngineStopped)],
    ["Stopping+HostFailed unknown", stopping, ev(K.HostFailed, { failure: HostFailure.Unknown }), err(R.Transcription, true)],
    ["Stale HostFailed (other run) changes nothing", listening, { kind: K.HostFailed, run: 4, failure: HostFailure.EngineStopped }, listening],
    ["Listening+Interrupted", listening, ev(K.Interrupted), err(R.Interrupted)],
    ["Listening+SessionChanged", listening, ev(K.SessionChanged), err(R.Interrupted)],
    ["Stopping+Final", stopping, ev(K.Final, { text: "x" }), { phase: P.Idle, lastRun: 5 }],
    ["Stopping+Empty", stopping, ev(K.Empty), err(R.NoSpeech)],
    ["Stopping+EngineFailed", stopping, ev(K.EngineFailed), err(R.Transcription, true)],
    ["Error+Retry (retryable)", err(R.Transcription, true), { kind: K.Retry }, { phase: P.Stopping, run: 6, mode: LiveMode.Buffer, queuedPhrases: [], delivered: "" }],
    ["Error+Start", err(R.Engine), { kind: K.Start }, { phase: P.Preparing, run: 6 }],
    ["Error+Dismiss", err(R.Engine), { kind: K.Dismiss }, { phase: P.Idle, lastRun: 5 }],
    ["Error(no_speech)+NoSpeechExpired", err(R.NoSpeech), ev(K.NoSpeechExpired), { phase: P.Idle, lastRun: 5 }],
  ] as [string, DictationState, DictationEvent, DictationState][])("%s", (_n, from, event, next) => {
    const result = reduceDictation(from, event);
    expect(result.state).toEqual(next);
    expect(result.refused).toBe(false);
  });
});

describe("stale events keep the same state object", () => {
  const runEvents: DictationEvent[] = [
    ...[K.PermissionDenied, K.ModelMissing, K.EngineFailed, K.Ready, K.Stop, K.DeviceLost, K.Interrupted, K.SessionChanged, K.Empty, K.NoSpeechExpired].map((k) => ev(k, { run: 4 })),
    ev(K.Phrase, { run: 4, text: "t" }),
    ev(K.Partial, { run: 4, text: "t" }),
    ev(K.PhraseInserted, { run: 4, start: 0, end: 1 }),
    ev(K.DraftEdited, { run: 4, edit: { start: 0, deleted: 0, inserted: 1 } }),
    ev(K.DraftCleared, { run: 4 }),
    ev(K.DraftSessionChanged, { run: 4 }),
    ev(K.Final, { run: 4, text: "t" }),
  ];
  test.each([["idle", { phase: P.Idle, lastRun: 5 } as DictationState], ["preparing", preparing], ["listening", listening], ["stopping", stopping], ["error", err(R.NoSpeech)]])("%s", (_n, state) => {
    for (const event of runEvents) expect(reduceDictation(state, event).state).toBe(state);
  });
});

describe("rules", () => {
  test.each([["preparing", preparing], ["listening", listening], ["stopping", stopping]])("a Start while %s is refused", (_n, state) => {
    const result = reduceDictation(state, { kind: K.Start });
    expect(result.state).toBe(state);
    expect(result.refused).toBe(true);
  });

  test.each([["Idle", idle], ["Listening", listening], ["Stopping", stopping], ["non-retryable Error", err(R.Engine)]])("Retry from %s changes nothing", (_n, state) => {
    expect(reduceDictation(state, { kind: K.Retry }).state).toBe(state);
  });

  test.each([R.Microphone, R.ModelMissing, R.Engine, R.Interrupted, R.Transcription])("NoSpeechExpired does not clear a %s error", (reason) => {
    const state = err(reason);
    expect(reduceDictation(state, ev(K.NoSpeechExpired)).state).toBe(state);
  });

  test.each([
    ["Idle+Stop", idle, ev(K.Stop, { run: 4 })],
    ["Preparing+Cancel", preparing, { kind: K.Cancel }],
    ["Preparing+Phrase", preparing, ev(K.Phrase, { text: "x" })],
    ["Stopping+Cancel", stopping, { kind: K.Cancel }],
    ["Stopping+Phrase", stopping, ev(K.Phrase, { text: "x" })],
    ["Listening+Final", listening, ev(K.Final, { text: "x" })],
    ["Error+Ready", err(R.Engine), ev(K.Ready)],
    ["Idle+Dismiss", idle, { kind: K.Dismiss }],
  ] as [string, DictationState, DictationEvent][])("unlisted pair %s is unchanged", (_n, state, event) => {
    expect(reduceDictation(state, event).state).toBe(state);
  });

  test("Final commits the text with the queued phrases in order", () => {
    expect(reduceDictation(stopping, ev(K.Final, { text: "x" })).effects).toEqual([{ kind: DictationEffectKind.Commit, text: "x", queued: ["a", "b"], span: null }]);
  });

  test("phrases queue in arrival order", () => {
    let state: DictationState = { ...listening, queuedPhrases: [] } as DictationState;
    for (const text of ["one", "two", "three"]) state = reduceDictation(state, ev(K.Phrase, { text })).state;
    expect(state).toMatchObject({ phase: P.Listening, queuedPhrases: ["one", "two", "three"] });
  });

  test("Empty starts the no_speech timer; leaving that error clears it", () => {
    expect(reduceDictation(stopping, ev(K.Empty)).effects).toEqual([{ kind: DictationEffectKind.StartNoSpeechTimer }]);
    expect(reduceDictation(err(R.NoSpeech), { kind: K.Dismiss }).effects).toEqual([{ kind: DictationEffectKind.ClearNoSpeechTimer }]);
    expect(reduceDictation(err(R.NoSpeech), { kind: K.Start }).effects).toEqual([{ kind: DictationEffectKind.ClearNoSpeechTimer }]);
    expect(NO_SPEECH_CLEAR_MS).toBe(2500);
  });

  test("the run counter increases across Start, Retry and Start again", () => {
    let state = reduceDictation(initialDictation, { kind: K.Start }).state;
    expect(state).toEqual({ phase: P.Preparing, run: 1 });
    state = reduceDictation(state, ev(K.Stop, { run: 1 })).state;
    state = reduceDictation(state, ev(K.EngineFailed, { run: 1 })).state;
    state = reduceDictation(state, { kind: K.Retry }).state;
    expect(state).toMatchObject({ phase: P.Stopping, run: 2 });
    state = reduceDictation(state, ev(K.EngineFailed, { run: 2 })).state;
    expect(reduceDictation(state, { kind: K.Start }).state).toEqual({ phase: P.Preparing, run: 3 });
  });

  test("an event of the run before a Retry is stale", () => {
    const retried = reduceDictation(err(R.Transcription, true), { kind: K.Retry }).state;
    expect(reduceDictation(retried, ev(K.Final, { run: 5, text: "old" })).state).toBe(retried);
  });
});

describe("selectors", () => {
  test.each([
    ["idle", idle, false, true, false, false, false],
    ["preparing", preparing, true, false, true, false, false],
    ["listening", listening, true, false, true, true, false],
    ["stopping", stopping, true, false, false, false, false],
    ["error", err(R.Engine), false, true, false, false, false],
    ["retryable error", err(R.Transcription, true), false, true, false, false, true],
  ] as [string, DictationState, boolean, boolean, boolean, boolean, boolean][])("%s", (_n, state, busy, start, stop, cancel, retry) => {
    expect([isBusy(state), canStart(state), canStop(state), canCancel(state), canRetry(state)]).toEqual([busy, start, stop, cancel, retry]);
  });
});
