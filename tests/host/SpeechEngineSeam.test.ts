import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core";
import { DriverTranscriber, FakeEngine, FakeEngineDriver } from "@agent-harness/host";
import type { EngineAvailability } from "@agent-harness/host";

const PCM = new Float32Array(1600);
const MODEL = "/models/tiny.bin";

function build(script: ConstructorParameters<typeof FakeEngine>[0] = [], state?: EngineAvailability, path: string | null = MODEL) {
  const engine = new FakeEngine(script);
  const transcriber = new DriverTranscriber(new FakeEngineDriver(engine, state), () => path);
  return { engine, transcriber };
}

describe("DriverTranscriber over the fake driver", () => {
  test("returns the scripted text and loads once for concurrent first calls", async () => {
    const { engine, transcriber } = build(["one", "two"]);
    const texts = await Promise.all([transcriber.transcribe(PCM, "en"), transcriber.transcribe(PCM, null)]);
    expect(texts.sort()).toEqual(["one", "two"]);
    expect(engine.loads).toBe(1);
    expect(engine.loadedPath).toBe(MODEL);
  });

  const cases: { name: string; state?: EngineAvailability; path: string | null; expected: unknown }[] = [
    { name: "driver unavailable", state: { available: false, reason: "no engine here" }, path: MODEL, expected: { available: false, reason: "no engine here" } },
    { name: "no model path", path: null, expected: { available: false, reason: "the speech model is not downloaded" } },
    { name: "both fine", path: MODEL, expected: { available: true } },
  ];
  test.each(cases)("availability: $name", ({ state, path, expected }) => {
    expect(build([], state, path).transcriber.availability()).toEqual(expected as never);
  });

  test("an engine crash drops the engine and the next call reloads", async () => {
    const { engine, transcriber } = build([{ crash: true }, "again"]);
    await expect(transcriber.transcribe(PCM, null)).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed });
    expect(await transcriber.transcribe(PCM, null)).toBe("again");
    expect(engine.loads).toBe(2);
  });

  test("a load failure becomes speech_engine_failed and a later call retries", async () => {
    const { engine, transcriber } = build(["ok"]);
    engine.loadError = "boom";
    await expect(transcriber.transcribe(PCM, null)).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed });
    engine.loadError = null;
    expect(await transcriber.transcribe(PCM, null)).toBe("ok");
  });

  test("an unknown engine error becomes speech_engine_failed", async () => {
    const { engine, transcriber } = build();
    engine.transcribe = () => Promise.reject(new Error("odd"));
    await expect(transcriber.transcribe(PCM, null)).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed, message: "odd" });
  });

  test("an aborted signal rejects and leaves the transcriber usable", async () => {
    const { engine, transcriber } = build(["ignored", "fine"]);
    const aborted = AbortSignal.abort();
    await expect(transcriber.transcribe(PCM, null, aborted)).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.calls).toHaveLength(0);
    const controller = new AbortController();
    const pending = transcriber.transcribe(PCM, null, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(await transcriber.transcribe(PCM, null)).toBe("fine");
  });

  test("dispose unloads the engine", async () => {
    const { engine, transcriber } = build(["x"]);
    await transcriber.transcribe(PCM, null);
    await transcriber.dispose();
    expect(engine.unloads).toBe(1);
  });
});
