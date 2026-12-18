import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { DriverTranscriber, FakeEngine, FakeEngineDriver } from "@agent-harness/host";
import { SpeechState, hostSpeechStart } from "@agent-harness/host/methods/Speech";
import { WHISPER_TINY } from "@agent-harness/host/speech/Catalogue";
import { ModelLibrary } from "@agent-harness/host/speech/ModelLibrary";

// The warm start: `speech.start` of a local address loads the model in the background; a remote address never does; a failure is left to the first decode.

const CALLER = { caller: {} as never };
const LOCAL = `local:${WHISPER_TINY.id}`;
const dirs: string[] = [];

function open(engine = new FakeEngine(), withFile = true) {
  const dir = mkdtempSync(join(tmpdir(), "speech-warm-"));
  dirs.push(dir);
  if (withFile) {
    mkdirSync(join(dir, "speech", "models", WHISPER_TINY.revision), { recursive: true });
    writeFileSync(join(dir, "speech", "models", WHISPER_TINY.revision, WHISPER_TINY.fileName), "");
  }
  const library = new ModelLibrary({ dataDir: dir, entries: [{ ...WHISPER_TINY, sizeBytes: 0 }] });
  const control = new DriverTranscriber(new FakeEngineDriver(engine), (id) => library.modelPath(id));
  return { engine, control, library };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("DriverTranscriber.warm", () => {
  test("the model is loaded before the first decode, once", async () => {
    const { engine, control } = open(new FakeEngine(["hello"]));
    await control.warm(WHISPER_TINY.id);
    expect(engine.loads).toBe(1);
    expect(await control.transcribe(new Float32Array(160), "en", undefined, { model: WHISPER_TINY.id })).toBe("hello");
    expect(engine.loads).toBe(1);
  });

  test("a second warm of the loaded model loads nothing", async () => {
    const { engine, control } = open();
    await control.warm(WHISPER_TINY.id);
    await control.warm(WHISPER_TINY.id);
    expect(engine.loads).toBe(1);
  });

  test("a load failure resolves, and the first decode reports it", async () => {
    const engine = new FakeEngine();
    engine.loadError = "no luck";
    const { control } = open(engine);
    await control.warm(WHISPER_TINY.id);
    await expect(control.transcribe(new Float32Array(160), "en", undefined, { model: WHISPER_TINY.id })).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed });
  });

  test("a model file that is missing resolves, and the first decode reports it", async () => {
    const { engine, control } = open(new FakeEngine(), false);
    await control.warm(WHISPER_TINY.id);
    expect(engine.loads).toBe(0);
    await expect(control.transcribe(new Float32Array(160), "en", undefined, { model: WHISPER_TINY.id })).rejects.toMatchObject({ code: AiErrorCode.SpeechModelMissing });
  });
});

describe("hostSpeechStart and the warm start", () => {
  function recording() {
    const log: string[] = [];
    const warmed: (string | undefined)[] = [];
    const { control, library } = open();
    const transcriber: LocalTranscriber = {
      availability: (model) => control.availability(model),
      transcribe: async () => {
        log.push("transcribe");
        return "";
      },
      warm: async (model) => {
        log.push("warm");
        warmed.push(model);
      },
    };
    const state = new SpeechState({ models: library, engine: control }, { transcriber, transcribe: async () => "" });
    return { state, log, warmed };
  }

  test("a local address warms the model id of the address, before any decode", async () => {
    const { state, log, warmed } = recording();
    hostSpeechStart(state, { ...CALLER, run: 1, model: LOCAL });
    await settle();
    expect(log).toEqual(["warm"]);
    expect(warmed).toEqual([WHISPER_TINY.id]);
  });

  test.each([
    { name: "a remote address with no consent is refused", model: "openai:whisper-1", consented: false },
    { name: "a remote address with consent does not warm", model: "openai:whisper-1", consented: true },
  ])("$name", async ({ model, consented }) => {
    const { state, log } = recording();
    if (consented) {
      state.consent.grant(model);
    }
    try {
      hostSpeechStart(state, { ...CALLER, run: 1, model });
    } catch {
      // the refusal is the expected end of the first row
    }
    await settle();
    expect(log).toEqual([]);
  });

  test("a failed warm does not fail the session", async () => {
    const engine = new FakeEngine();
    engine.loadError = "no luck";
    const { control, library } = open(engine);
    const state = new SpeechState({ models: library, engine: control }, { transcriber: control, transcribe: async () => "" });
    expect(hostSpeechStart(state, { ...CALLER, run: 1, model: LOCAL }).run).toBe(1);
    await settle();
    await expect(control.transcribe(new Float32Array(160), "en", undefined, { model: WHISPER_TINY.id })).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed });
  });

  test("a warm that throws at once does not fail the session", () => {
    const { control, library } = open();
    const transcriber: LocalTranscriber = {
      availability: (model) => control.availability(model),
      transcribe: async () => "",
      warm: () => {
        throw new Error("boom");
      },
    };
    const state = new SpeechState({ models: library, engine: control }, { transcriber, transcribe: async () => "" });
    expect(hostSpeechStart(state, { ...CALLER, run: 1, model: LOCAL }).run).toBe(1);
  });
});
