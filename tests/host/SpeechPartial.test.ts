import { describe, expect, test } from "bun:test";

import { SPEECH_PARTIAL_EVERY_MS, SPEECH_PARTIAL_MAX_PHRASE_MS, SPEECH_SAMPLE_RATE, SpeechEventKind } from "@agent-harness/core/Speech";
import { bytesToBase64 } from "@agent-harness/core/Wav";
import { SPEECH_FRAME_BYTES } from "@agent-harness/host/speech/Destination";
import { PartialEffectKind, PartialEventKind, PartialStateKind, idlePartial, reducePartial } from "@agent-harness/host/speech/PartialTranscription";
import type { PartialConfig, PartialEffect, PartialEvent, PartialState } from "@agent-harness/host/speech/PartialTranscription";
import { SpeechService } from "@agent-harness/host/speech/SpeechService";
import type { SpeechEvent, SpeechServiceOptions } from "@agent-harness/host/speech/SpeechService";

// The pure state first (a table of event scripts), then the service with a fake clock. Frames: S (loud) or . (quiet), 100 ms each.

const config: PartialConfig = { everyMs: SPEECH_PARTIAL_EVERY_MS, maxSamples: (SPEECH_PARTIAL_MAX_PHRASE_MS * SPEECH_SAMPLE_RATE) / 1000 };
const samples = (ms: number): number => (ms * SPEECH_SAMPLE_RATE) / 1000;
const opened = (at = 0): PartialEvent => ({ kind: PartialEventKind.PhraseOpened, phraseSeq: 1, at });
const frame = (at: number, openMs: number | null = 500, decodeBusy = false): PartialEvent => ({ kind: PartialEventKind.Frame, at, openSamples: openMs === null ? null : samples(openMs), decodeBusy });
const done = (snapshotId: number, text: string | null = "hi"): PartialEvent => ({ kind: PartialEventKind.DecodeDone, snapshotId, text });
const closed: PartialEvent = { kind: PartialEventKind.PhraseClosed };
const stopped: PartialEvent = { kind: PartialEventKind.Stopped };

function run(events: readonly PartialEvent[]): { state: PartialState; effects: PartialEffect["kind"][] } {
  let state = idlePartial;
  const effects: PartialEffect["kind"][] = [];
  for (const event of events) {
    const next = reducePartial(state, event, config);
    state = next.state;
    effects.push(...next.effects.map((effect) => effect.kind));
  }
  return { state, effects };
}

const { StartPartial: start, EmitPartial: emit, Drop: drop } = PartialEffectKind;

describe("partial drafts state", () => {
  const rows: { name: string; events: PartialEvent[]; state: PartialStateKind; effects: PartialEffect["kind"][] }[] = [
    { name: "before the interval: not started", events: [opened(0), frame(999)], state: PartialStateKind.Waiting, effects: [] },
    { name: "at the interval: started", events: [opened(0), frame(1000)], state: PartialStateKind.Running, effects: [start] },
    { name: "result: emitted, waiting for the next interval", events: [opened(0), frame(1000), done(1)], state: PartialStateKind.Waiting, effects: [start, emit] },
    { name: "the interval counts from the start of the last decode", events: [opened(0), frame(1000), done(1), frame(1999)], state: PartialStateKind.Waiting, effects: [start, emit] },
    { name: "second interval: started again", events: [opened(0), frame(1000), done(1), frame(2000)], state: PartialStateKind.Running, effects: [start, emit, start] },
    { name: "phrase longer than the cap: not started", events: [opened(0), frame(1000, SPEECH_PARTIAL_MAX_PHRASE_MS + 100)], state: PartialStateKind.Waiting, effects: [] },
    { name: "phrase at the cap: started", events: [opened(0), frame(1000, SPEECH_PARTIAL_MAX_PHRASE_MS)], state: PartialStateKind.Running, effects: [start] },
    { name: "a decode is busy: not started", events: [opened(0), frame(1000, 500, true)], state: PartialStateKind.Waiting, effects: [] },
    { name: "nothing audible: not started", events: [opened(0), frame(1000, null)], state: PartialStateKind.Waiting, effects: [] },
    { name: "one in flight: no second start", events: [opened(0), frame(1000), frame(2000), frame(3000)], state: PartialStateKind.Running, effects: [start] },
    { name: "failed decode: nothing emitted", events: [opened(0), frame(1000), done(1, null)], state: PartialStateKind.Waiting, effects: [start] },
    { name: "empty text: nothing emitted", events: [opened(0), frame(1000), done(1, "")], state: PartialStateKind.Waiting, effects: [start] },
    { name: "phrase closed before the result: dropped", events: [opened(0), frame(1000), closed, done(1)], state: PartialStateKind.Idle, effects: [start, drop] },
    { name: "stale snapshot id: dropped", events: [opened(0), frame(1000), done(7)], state: PartialStateKind.Running, effects: [start, drop] },
    { name: "next phrase waits for the old decode to end", events: [opened(0), frame(1000), closed, opened(1500), frame(2600)], state: PartialStateKind.Waiting, effects: [start] },
    { name: "next phrase starts after the old decode ended", events: [opened(0), frame(1000), closed, done(1), opened(1500), frame(2600)], state: PartialStateKind.Running, effects: [start, drop, start] },
    { name: "stop while running: idle, no emit later", events: [opened(0), frame(1000), stopped, done(1)], state: PartialStateKind.Idle, effects: [start, drop] },
    { name: "frame without an open phrase: nothing", events: [frame(5000)], state: PartialStateKind.Idle, effects: [] },
  ];
  test.each(rows)("$name", ({ events, state, effects }) => {
    const result = run(events);
    expect(result.state.kind).toBe(state);
    expect(result.effects).toEqual(effects);
  });
});

const pcmB64 = (level: number): string => bytesToBase64(new Uint8Array(new Int16Array(SPEECH_FRAME_BYTES / 2).fill(level).buffer));
const loud = pcmB64(6500);
const silent = pcmB64(0);

function setup(isLocal: boolean, options: Partial<SpeechServiceOptions> = {}) {
  let clock = 1000;
  let calls = 0;
  const service = new SpeechService({
    now: () => clock,
    log: () => {},
    transcribe: async () => `text ${++calls}`,
    ...options,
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
  const events = async (): Promise<SpeechEvent[]> => {
    await service.stop({ sessionId: started.sessionId, run: 1 });
    const out: SpeechEvent[] = [];
    for await (const item of service.follow({ sessionId: started.sessionId })) {
      out.push(item.event);
    }
    return out;
  };
  return { feed, events, calls: () => calls, service, sessionId: started.sessionId };
}

const partialSeqs = (events: readonly SpeechEvent[]): number[] => events.flatMap((event) => (event.kind === SpeechEventKind.Partial ? [event.phraseSeq] : []));

describe("partial drafts in the service", () => {
  test("a local open phrase: a partial about each second, with the phrase_seq the phrase will get", async () => {
    const { feed, events, calls } = setup(true);
    await feed("S".repeat(25));
    expect(calls()).toBe(2);
    expect(partialSeqs(await events())).toEqual([1, 1]);
  });

  test("the phrase after the partials keeps the same phrase_seq in the next partial series", async () => {
    const { feed, events } = setup(true);
    await feed(`${"S".repeat(25)}......${"S".repeat(25)}`);
    const all = await events();
    expect(partialSeqs(all)).toEqual([1, 1, 2, 2]);
    expect(all.filter((event) => event.kind === SpeechEventKind.Phrase)).toHaveLength(2);
  });

  test("a remote session: no partial", async () => {
    const { feed, events, calls } = setup(false);
    await feed("S".repeat(25));
    expect(calls()).toBe(0);
    expect(partialSeqs(await events())).toEqual([]);
  });

  test.each([0, -1])("partialEveryMs %d: no partial", async (partialEveryMs) => {
    const { feed, events, calls } = setup(true, { partialEveryMs });
    await feed("S".repeat(25));
    expect(calls()).toBe(0);
    expect(partialSeqs(await events())).toEqual([]);
  });

  test("a decode in flight: no second one starts", async () => {
    let calls = 0;
    const { feed, service, sessionId } = setup(true, { transcribe: () => { calls += 1; return new Promise<string>(() => {}); } });
    await feed("S".repeat(35));
    expect(calls).toBe(1);
    await service.stop({ sessionId, run: 1, cancel: true });
  });

  test("a speculative decode runs: no partial", async () => {
    const { feed, calls } = setup(true);
    await feed("SSSSSSS....");
    expect(calls()).toBe(1);
  });

  test("cancel: a result that comes later is not sent", async () => {
    let release: (text: string) => void = () => {};
    const { feed, service, sessionId } = setup(true, { transcribe: () => new Promise<string>((resolve) => { release = resolve; }) });
    await feed("S".repeat(12));
    await service.stop({ sessionId, run: 1, cancel: true });
    release("late");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const out: SpeechEvent[] = [];
    for await (const item of service.follow({ sessionId })) {
      out.push(item.event);
    }
    expect(out.map((event) => event.kind)).toEqual([SpeechEventKind.Ended]);
  });
});
