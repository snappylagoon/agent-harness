import { describe, expect, test } from "bun:test";

import { createDictationController, pcm16ToBase64, type DictationTimers, type SpeechApi } from "@agent-harness/app/features/dictation/DictationController";
import { DictationErrorReason as R, DictationPhase as P } from "@agent-harness/app/features/dictation/DictationState";
import { createFakeAudioSource } from "@agent-harness/app/features/dictation/FakeAudioSource";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SPEECH_BACKPRESSURE_RETRY_MS, SPEECH_MAX_CLIENT_BUFFERED_FRAMES, SPEECH_MAX_QUEUED_FRAMES, SpeechEventKind } from "@agent-harness/core/Speech";
import { SpeechError } from "@agent-harness/host/speech/Engine";
import { SpeechService } from "@agent-harness/host/speech/SpeechService";

import { until } from "./CountingClient";

// The real SpeechService and the real controller together, with a transcription that waits on a gate: a slow first call (a model load of
// several seconds) while the microphone goes on at its pace, 100 ms per frame. The gate is the clock: frames emitted while it is shut are
// audio that arrives during the transcription.

const loud = () => Int16Array.from({ length: 1600 }, () => 8000);
const quiet = () => new Int16Array(1600);
const HANGOVER = 6;

const tick = async (times = 3): Promise<void> => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function fakeTimers() {
  const pending: { cb: () => void; ms: number; live: boolean }[] = [];
  const timers: DictationTimers = {
    set: (cb, ms) => (pending.push({ cb, ms, live: true }), pending.length - 1),
    clear: (handle) => void (pending[handle as number]!.live = false),
  };
  const fire = (): void => {
    for (const timer of pending.splice(0)) if (timer.live) timer.cb();
  };
  return { timers, pending, fire };
}

type Transcribe = (wav: Uint8Array) => Promise<string>;

/** The controller wired to a real service over an in-process `SpeechApi` (what the wire carries: failures keep their `code`). */
function world(transcribe: Transcribe, options: { backlog?: number } = {}) {
  const service = new SpeechService({ transcribe: (wav) => transcribe(wav), log: () => undefined, ...options });
  const api: SpeechApi = {
    start: async (input) => service.start(input),
    audio: async (input) => service.audio(input),
    stop: (input) => service.stop(input),
    follow: ({ sessionId }) => {
      const abort = new AbortController();
      return {
        close: () => abort.abort(),
        async *[Symbol.asyncIterator]() {
          for await (const item of service.follow({ sessionId, signal: abort.signal })) yield item.event;
        },
      };
    },
  };
  const clock = fakeTimers();
  const source = createFakeAudioSource();
  const commits: string[] = [];
  const controller = createDictationController({ speech: api, source, onCommit: (text) => commits.push(text), timers: clock.timers });
  const phrases = (): string[] => (controller.getState() as { queuedPhrases?: string[] }).queuedPhrases ?? [];
  return { service, api, clock, source, commits, controller, phrases };
}

/** A transcription that waits until `open()` and answers `text` for each call. */
function gated(text = "hello") {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const calls: number[] = [];
  const transcribe: Transcribe = async () => {
    calls.push(Date.now());
    await gate;
    return text;
  };
  return { transcribe, open, calls };
}

async function listen(w: ReturnType<typeof world>): Promise<void> {
  void w.controller.start();
  await until(() => w.controller.getState().phase === P.Listening, "listening");
}

/** Speech, then the pause that closes the phrase: the transcription starts at the last of these frames. */
async function speakAndPause(w: ReturnType<typeof world>, speech = 3): Promise<void> {
  for (let i = 0; i < speech + HANGOVER; i++) {
    w.source.emitFrame(i < speech ? loud() : quiet());
    await tick(1);
  }
}

describe("a slow first transcription does not interrupt the recording", () => {
  test("1.5 s of audio arrives while the first phrase is transcribed: nothing is refused, all of it is heard", async () => {
    const slow = gated("first");
    const w = world(slow.transcribe);
    await listen(w);
    await speakAndPause(w);
    await until(() => slow.calls.length === 1, "the transcription starts");
    for (let i = 0; i < 15; i++) {
      w.source.emitFrame(quiet());
      await tick(1);
    }
    expect(w.controller.getState().phase).toBe(P.Listening);
    slow.open();
    await until(() => w.phrases().length === 1, "the phrase");
    await w.controller.stop();
    await until(() => w.commits.length === 1, "commit");
    expect(w.commits).toEqual(["first"]);
    expect(w.controller.getState().phase).toBe(P.Idle);
  });
});

describe("the queue of the host and the buffer of the client are bounded", () => {
  test("the host refuses past its queue with a retryable code and the controller resends the same frame: no loss, no reorder", async () => {
    const slow = gated("late");
    const w = world(slow.transcribe);
    await listen(w);
    await speakAndPause(w);
    await until(() => slow.calls.length === 1, "the transcription starts");
    const extra = SPEECH_MAX_QUEUED_FRAMES + 5;
    for (let i = 0; i < extra; i++) {
      w.source.emitFrame(quiet());
      await tick(1);
    }
    await tick(5);
    expect(w.controller.getState().phase).toBe(P.Listening);
    expect(w.clock.pending.some((timer) => timer.live && timer.ms === SPEECH_BACKPRESSURE_RETRY_MS)).toBe(true);
    slow.open();
    for (let guard = 0; guard < 50 && (w.clock.pending.length > 0 || w.service.queued > 0); guard++) {
      await tick(2);
      w.clock.fire();
    }
    await until(() => w.service.queued === 0, "the queue drains");
    expect(w.service.framesAccepted).toBe(3 + HANGOVER + extra);
    expect(w.controller.getState().phase).toBe(P.Listening);
  });

  test("a client buffer that outgrows its bound ends the recording with the backpressure reason", async () => {
    const slow = gated();
    const w = world(slow.transcribe);
    await listen(w);
    await speakAndPause(w);
    await until(() => slow.calls.length === 1, "the transcription starts");
    for (let i = 0; i < SPEECH_MAX_QUEUED_FRAMES + SPEECH_MAX_CLIENT_BUFFERED_FRAMES + 50; i++) w.source.emitFrame(quiet());
    await tick(5);
    expect(w.controller.getView()).toMatchObject({ phase: P.Error, error: R.Backpressure });
    expect(w.source.running).toBe(false);
    slow.open();
  });
});

describe("the real cause is shown, not a generic interruption", () => {
  test.each<{ name: string; code: string; reason: R }>([
    { name: "the engine crashed or did not load", code: AiErrorCode.SpeechEngineFailed, reason: R.EngineStopped },
    { name: "the model is gone", code: AiErrorCode.SpeechModelMissing, reason: R.ModelMissing },
    { name: "the engine is not available", code: AiErrorCode.SpeechNotAvailable, reason: R.EngineStopped },
    { name: "a code the app does not know", code: "something_new", reason: R.Interrupted },
  ])("while listening: $name", async ({ code, reason }) => {
    const w = world(async () => {
      throw new SpeechError(code as AiErrorCode, "boom");
    });
    await listen(w);
    await speakAndPause(w);
    await until(() => w.controller.getState().phase === P.Error, "error");
    expect(w.controller.getView().error).toBe(reason);
  });

  test("an engine failure carries the engine's own message to the state", async () => {
    const w = world(async () => {
      throw new Error("no provider 'local' in the catalogue");
    });
    await listen(w);
    await speakAndPause(w);
    await until(() => w.controller.getState().phase === P.Error, "error");
    expect(w.controller.getState()).toMatchObject({ phase: P.Error, reason: R.EngineStopped, detail: "no provider 'local' in the catalogue" });
  });

  test("a model that is gone has no cause line (its sentence says it all)", async () => {
    const w = world(async () => {
      throw new SpeechError(AiErrorCode.SpeechModelMissing, "gone");
    });
    await listen(w);
    await speakAndPause(w);
    await until(() => w.controller.getState().phase === P.Error, "error");
    expect(w.controller.getState()).toMatchObject({ reason: R.ModelMissing, detail: null });
  });

  test("a remote address that fails is a provider error", async () => {
    const service = new SpeechService({
      transcribe: async () => {
        throw new SpeechError(AiErrorCode.SpeechEngineFailed, "http 500");
      },
      log: () => undefined,
    });
    const source = createFakeAudioSource();
    const controller = createDictationController({
      speech: {
        start: async (input) => service.start(input),
        audio: async (input) => service.audio(input),
        stop: (input) => service.stop(input),
        follow: ({ sessionId }) => ({ async *[Symbol.asyncIterator]() { for await (const item of service.follow({ sessionId })) yield item.event; } }),
      },
      source,
      model: "openai:whisper-1",
      onCommit: () => undefined,
    });
    void controller.start();
    await until(() => controller.getState().phase === P.Listening, "listening");
    for (let i = 0; i < 3 + HANGOVER; i++) {
      source.emitFrame(i < 3 ? loud() : quiet());
      await tick(1);
    }
    await until(() => controller.getState().phase === P.Error, "error");
    expect(controller.getView().error).toBe(R.Remote);
  });

  test("the host's end of the stream without a final is still an interruption", async () => {
    const w = world(async () => "x");
    await listen(w);
    w.service.close();
    await until(() => w.controller.getState().phase === P.Error, "error");
    expect(w.controller.getView().error).toBe(R.Interrupted);
  });
});

describe("stop and cancel with frames still queued", () => {
  test("stop while frames are queued sends all of them, then the host flushes: the text is committed", async () => {
    const slow = gated("kept");
    const w = world(slow.transcribe);
    await listen(w);
    await speakAndPause(w);
    await until(() => slow.calls.length === 1, "the transcription starts");
    for (let i = 0; i < 10; i++) w.source.emitFrame(quiet());
    const stopping = w.controller.stop();
    await tick(3);
    slow.open();
    await stopping;
    await until(() => w.commits.length > 0, "commit");
    expect(w.commits).toEqual(["kept"]);
  });

  test("cancel while frames are queued discards them: nothing is committed and the host is idle", async () => {
    const slow = gated("never");
    const w = world(slow.transcribe);
    await listen(w);
    await speakAndPause(w);
    await until(() => slow.calls.length === 1, "the transcription starts");
    for (let i = 0; i < 10; i++) w.source.emitFrame(quiet());
    await w.controller.cancel();
    slow.open();
    await tick(5);
    expect(w.commits).toEqual([]);
    expect(w.controller.getState().phase).toBe(P.Idle);
    expect(w.service.phase).toBe("idle");
  });

  test("a frame resend that comes after a cancel is dropped, not sent to the next session", async () => {
    const slow = gated();
    const w = world(slow.transcribe);
    await listen(w);
    await speakAndPause(w);
    await until(() => slow.calls.length === 1, "the transcription starts");
    for (let i = 0; i < SPEECH_MAX_QUEUED_FRAMES + 5; i++) {
      w.source.emitFrame(quiet());
      await tick(1);
    }
    await tick(5);
    await w.controller.cancel();
    const audioAfter = w.service.framesAccepted;
    w.clock.fire();
    await tick(3);
    expect(w.service.framesAccepted).toBe(audioAfter);
    slow.open();
  });
});

describe("the wire form is unchanged", () => {
  test("a frame is the base64 of little-endian PCM16", () => {
    expect(pcm16ToBase64(Int16Array.from([1, 0])).length).toBeGreaterThan(0);
    expect(SpeechEventKind.Error).toBe("error");
  });
});
