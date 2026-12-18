import { describe, expect, test } from "bun:test";

import { SpeechEventKind } from "@agent-harness/core/Speech";
import { bytesToBase64 } from "@agent-harness/core/Wav";
import { SPEECH_FRAME_BYTES } from "@agent-harness/host/speech/Destination";
import { SpeechService } from "@agent-harness/host/speech/SpeechService";
import type { PhraseTiming, SpeechEvent } from "@agent-harness/host/speech/SpeechService";

// The timing hook of one decoded phrase. Frames: S (loud) or . (quiet), 100 ms each; the fake clock moves 100 ms per frame.

const pcmB64 = (level: number): string => bytesToBase64(new Uint8Array(new Int16Array(SPEECH_FRAME_BYTES / 2).fill(level).buffer));
const loud = pcmB64(6500);
const quiet = pcmB64(0);
const FRAME_MS = 100;

type Options = { text?: string; decodeMs?: number; onPhraseTiming?: ((timing: PhraseTiming) => void) | "none" };

function setup(options: Options = {}) {
  let clock = 1000;
  const timings: PhraseTiming[] = [];
  const service = new SpeechService({
    now: () => clock,
    log: () => {},
    transcribe: async () => {
      clock += options.decodeMs ?? 0;
      return options.text ?? "hello";
    },
    ...(options.onPhraseTiming === "none" ? {} : { onPhraseTiming: options.onPhraseTiming ?? ((timing: PhraseTiming) => void timings.push(timing)) }),
  });
  const started = service.start({ run: 1 });
  let seq = 0;
  const feed = async (pattern: string): Promise<void> => {
    for (const symbol of pattern) {
      clock += FRAME_MS;
      service.audio({ sessionId: started.sessionId, run: 1, seq: seq++, pcmB64: symbol === "S" ? loud : quiet });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const events = async (): Promise<SpeechEvent[]> => {
    const out: SpeechEvent[] = [];
    for await (const item of service.follow({ sessionId: started.sessionId })) {
      out.push(item.event);
    }
    return out;
  };
  return { service, started, timings, feed, events, now: () => clock, advance: (ms: number) => void (clock += ms) };
}

describe("phrase timing", () => {
  test("a phrase closed by the hangover: closed - speech end is 6 silent frames", async () => {
    const { feed, timings } = setup();
    await feed("SSS......");
    expect(timings).toHaveLength(1);
    expect((timings[0]?.closedMs ?? 0) - (timings[0]?.speechEndMs ?? 0)).toBe(6 * FRAME_MS);
    expect(timings[0]?.flushed).toBe(false);
    expect(timings[0]?.phraseSeq).toBe(1);
  });

  test("the flush at stop: closed is the stop time and flushed is true", async () => {
    const { service, started, feed, timings, advance, now } = setup();
    await feed("SSS..");
    expect(timings).toHaveLength(0);
    advance(250);
    const stopAt = now();
    await service.stop({ sessionId: started.sessionId, run: 1 });
    expect(timings).toHaveLength(1);
    expect(timings[0]?.closedMs).toBe(stopAt);
    expect(timings[0]?.flushed).toBe(true);
    expect(timings[0]?.speechEndMs).toBe(stopAt - 250 - 2 * FRAME_MS);
  });

  test("decode times bracket a transcribe that advances the clock", async () => {
    const { feed, timings } = setup({ decodeMs: 340 });
    await feed("SS......");
    const timing = timings[0];
    expect((timing?.decodeEndMs ?? 0) - (timing?.decodeStartMs ?? 0)).toBe(340);
    expect(timing?.decodeStartMs).toBe(timing?.closedMs ?? -1);
  });

  test("an empty text still reports", async () => {
    const { service, started, feed, timings, events } = setup({ text: "  " });
    await feed("SS......");
    await service.stop({ sessionId: started.sessionId, run: 1 });
    expect(timings).toHaveLength(1);
    expect((await events()).map((event) => event.kind)).toEqual([SpeechEventKind.Empty, SpeechEventKind.Ended]);
  });

  test("phrases are counted from 1", async () => {
    const { feed, timings } = setup();
    await feed("SS......SS......");
    expect(timings.map((timing) => timing.phraseSeq)).toEqual([1, 2]);
  });

  test("without a callback the events are the same", async () => {
    const run = async (onPhraseTiming: Options["onPhraseTiming"]): Promise<SpeechEvent[]> => {
      const { service, started, feed, events } = setup({ onPhraseTiming });
      await feed("SS......");
      await service.stop({ sessionId: started.sessionId, run: 1 });
      return events();
    };
    expect(await run("none")).toEqual(await run(() => {}));
  });

  test("a throwing callback does not fail the session", async () => {
    const { service, started, feed, events } = setup({
      onPhraseTiming: () => {
        throw new Error("boom");
      },
    });
    await feed("SS......");
    await service.stop({ sessionId: started.sessionId, run: 1 });
    expect((await events()).map((event) => event.kind)).toEqual([SpeechEventKind.Phrase, SpeechEventKind.Final, SpeechEventKind.Ended]);
  });
});
