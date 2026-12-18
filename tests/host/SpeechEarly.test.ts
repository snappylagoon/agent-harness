import { describe, expect, test } from "bun:test";

import { SPEECH_SAMPLE_RATE, SpeechEarly, SpeechEventKind } from "@agent-harness/core/Speech";
import { bytesToBase64 } from "@agent-harness/core/Wav";
import { SPEECH_FRAME_BYTES } from "@agent-harness/host/speech/Destination";
import {
  EARLY_MAX_PHRASE_MS,
  EarlyEffectKind,
  EarlyEventKind,
  EarlyStateKind,
  PhraseCloseReason,
  idleEarly,
  reduceEarly,
} from "@agent-harness/host/speech/EarlyTranscription";
import type { EarlyConfig, EarlyEffect, EarlyEvent, EarlyState } from "@agent-harness/host/speech/EarlyTranscription";
import { SpeechService } from "@agent-harness/host/speech/SpeechService";
import type { SpeechEvent } from "@agent-harness/host/speech/SpeechService";

// The pure state first (a table of event scripts), then the service with a fake clock. Frames: S (loud) or . (quiet), 100 ms each.

const local: EarlyConfig = { local: true, early: SpeechEarly.Auto };
const samples = (ms: number): number => (ms * SPEECH_SAMPLE_RATE) / 1000;
const opened: EarlyEvent = { kind: EarlyEventKind.PhraseOpened };
const speech: EarlyEvent = { kind: EarlyEventKind.FrameSpeech };
const quiet = (snapshotMs: number | null = 500): EarlyEvent => ({ kind: EarlyEventKind.FrameQuiet, snapshotSamples: snapshotMs === null ? null : samples(snapshotMs), at: 1 });
const done = (snapshotId: number, text: string | null = "hi"): EarlyEvent => ({ kind: EarlyEventKind.DecodeDone, snapshotId, text });
const closed = (reason: PhraseCloseReason): EarlyEvent => ({ kind: EarlyEventKind.PhraseClosed, reason });
const stopped: EarlyEvent = { kind: EarlyEventKind.Stopped };

function run(config: EarlyConfig, events: readonly EarlyEvent[]): { state: EarlyState; effects: EarlyEffect["kind"][] } {
  let state = idleEarly;
  const effects: EarlyEffect["kind"][] = [];
  for (const event of events) {
    const next = reduceEarly(state, event, config);
    state = next.state;
    effects.push(...next.effects.map((effect) => effect.kind));
  }
  return { state, effects };
}

const { StartSpeculation: start, DiscardSpeculation: discard, AwaitResult: awaitIt, UseResult: use } = EarlyEffectKind;
const three = [opened, quiet(), quiet(), quiet()];

describe("early transcription state", () => {
  const rows: { name: string; config?: EarlyConfig; events: EarlyEvent[]; state: EarlyStateKind; effects: EarlyEffect["kind"][] }[] = [
    { name: "quiet to the end: used", events: [...three, closed(PhraseCloseReason.Hangover)], state: EarlyStateKind.Idle, effects: [start, awaitIt] },
    { name: "decoded, then quiet to the end: used", events: [...three, done(1), closed(PhraseCloseReason.Hangover)], state: EarlyStateKind.Idle, effects: [start, use] },
    { name: "speech resumes: discarded", events: [...three, speech], state: EarlyStateKind.Open, effects: [start, discard] },
    { name: "stop in quiet: used", events: [...three, done(1), closed(PhraseCloseReason.Flush)], state: EarlyStateKind.Idle, effects: [start, use] },
    { name: "stop by cancel: discarded", events: [...three, done(1), stopped], state: EarlyStateKind.Idle, effects: [start, discard] },
    { name: "maximum length: discarded", events: [...three, done(1), closed(PhraseCloseReason.Max)], state: EarlyStateKind.Idle, effects: [start, discard] },
    { name: "remote: never started", config: { local: false, early: SpeechEarly.Auto }, events: [...three, closed(PhraseCloseReason.Hangover)], state: EarlyStateKind.Idle, effects: [] },
    { name: "early off: never started", config: { local: true, early: SpeechEarly.Off }, events: [...three, closed(PhraseCloseReason.Hangover)], state: EarlyStateKind.Idle, effects: [] },
    { name: "cap exceeded: never started", events: [opened, quiet(EARLY_MAX_PHRASE_MS + 100), quiet(EARLY_MAX_PHRASE_MS + 100), quiet(EARLY_MAX_PHRASE_MS + 100)], state: EarlyStateKind.Open, effects: [] },
    { name: "nothing to decode: never started", events: [opened, quiet(null), quiet(null), quiet(null)], state: EarlyStateKind.Open, effects: [] },
    { name: "too few quiet frames: not yet", events: [opened, quiet(), quiet()], state: EarlyStateKind.Open, effects: [] },
    { name: "result older than new audio: discarded", events: [...three, speech, done(1), quiet(), quiet(), quiet(), closed(PhraseCloseReason.Hangover)], state: EarlyStateKind.Idle, effects: [start, discard, start, awaitIt] },
    { name: "second speculation while one is in flight: not started", events: [...three, speech, quiet(), quiet(), quiet(), closed(PhraseCloseReason.Hangover)], state: EarlyStateKind.Idle, effects: [start, discard] },
    { name: "a failed decode: spent, nothing used", events: [...three, done(1, null), closed(PhraseCloseReason.Hangover)], state: EarlyStateKind.Idle, effects: [start, discard] },
  ];
  test.each(rows)("$name", ({ config, events, state, effects }) => {
    const result = run(config ?? local, events);
    expect(result.state.kind).toBe(state);
    expect(result.effects).toEqual(effects);
  });
});

const pcmB64 = (level: number): string => bytesToBase64(new Uint8Array(new Int16Array(SPEECH_FRAME_BYTES / 2).fill(level).buffer));
const loud = pcmB64(6500);
const silent = pcmB64(0);

function setup(isLocal: boolean) {
  let clock = 1000;
  let calls = 0;
  const service = new SpeechService({
    now: () => clock,
    log: () => {},
    transcribe: async () => `text ${++calls}`,
  });
  const started = service.start({ run: 1, local: isLocal });
  let seq = 0;
  const feed = async (pattern: string): Promise<void> => {
    for (const symbol of pattern) {
      clock += 100;
      service.audio({ sessionId: started.sessionId, run: 1, seq: seq++, pcmB64: symbol === "S" ? loud : silent });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const phrases = async (): Promise<string[]> => {
    await service.stop({ sessionId: started.sessionId, run: 1 });
    const out: SpeechEvent[] = [];
    for await (const item of service.follow({ sessionId: started.sessionId })) {
      out.push(item.event);
    }
    return out.flatMap((event) => (event.kind === SpeechEventKind.Phrase ? [event.text] : []));
  };
  return { feed, phrases, calls: () => calls };
}

describe("early transcription in the service", () => {
  test("local, quiet to the hangover: one decode, the phrase from it", async () => {
    const { feed, phrases, calls } = setup(true);
    await feed("SSS......");
    expect(calls()).toBe(1);
    expect(await phrases()).toEqual(["text 1"]);
    expect(calls()).toBe(1);
  });

  test("local, speech resumes: the first text is dropped and the phrase is decoded again", async () => {
    const { feed, phrases, calls } = setup(true);
    await feed("SSS...S......");
    expect(calls()).toBe(2);
    expect(await phrases()).toEqual(["text 2"]);
  });

  test("local, stop in quiet after the snapshot: the flush uses it", async () => {
    const { feed, phrases, calls } = setup(true);
    await feed("SSS...");
    expect(await phrases()).toEqual(["text 1"]);
    expect(calls()).toBe(1);
  });

  test("not local: exactly one decode", async () => {
    const { feed, phrases, calls } = setup(false);
    await feed("SSS......");
    expect(calls()).toBe(1);
    expect(await phrases()).toEqual(["text 1"]);
  });
});
