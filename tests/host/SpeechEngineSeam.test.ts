import { describe, expect, test } from "bun:test";

import { AiErrorCode, DEFAULT_LOCAL_SPEECH_MODEL_ID } from "@agent-harness/core";
import { DriverTranscriber, FakeEngine, FakeEngineDriver } from "@agent-harness/host";
import type { EngineAvailability } from "@agent-harness/host";

const PCM = new Float32Array(1600);
const MODEL = "/models/tiny.bin";

function build(script: ConstructorParameters<typeof FakeEngine>[0] = [], state?: EngineAvailability, path: string | null = MODEL) {
  const engine = new FakeEngine(script);
  const transcriber = new DriverTranscriber(new FakeEngineDriver(engine, state), () => path);
  return { engine, transcriber };
}

/** A transcriber with a fake clock (the idle timer) and a path per model id. */
function timed(script: ConstructorParameters<typeof FakeEngine>[0] = []) {
  const engine = new FakeEngine(script);
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const transcriber = new DriverTranscriber(new FakeEngineDriver(engine), (id) => `/models/${id}.gguf`, {
    setTimer: (run, ms) => timers.push({ run, ms, live: true }) - 1,
    clearTimer: (handle) => void (timers[handle as number]!.live = false),
  });
  const fire = (): void => timers.filter((timer) => timer.live).at(-1)!.run();
  return { engine, transcriber, timers, fire };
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
    // the child of the failed load is ended, so a failure leaks no process
    expect(engine.unloads).toBe(1);
    engine.loadError = null;
    expect(await transcriber.transcribe(PCM, null)).toBe("ok");
  });

  test("an unknown engine error becomes speech_engine_failed", async () => {
    const { engine, transcriber } = build();
    engine.transcribe = () => Promise.reject(new Error("odd"));
    await expect(transcriber.transcribe(PCM, null)).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed, message: "odd" });
  });

  test("an aborted signal rejects and leaves the transcriber usable", async () => {
    const { engine, transcriber } = build(["fine"]);
    const aborted = AbortSignal.abort();
    await expect(transcriber.transcribe(PCM, null, aborted)).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.calls).toHaveLength(0);
    const controller = new AbortController();
    const pending = transcriber.transcribe(PCM, null, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.calls).toHaveLength(0);
    expect(await transcriber.transcribe(PCM, null)).toBe("fine");
  });

  test("the model of a call picks the file, and another model replaces the loaded one", async () => {
    const { engine, transcriber } = timed(["a", "b", "c"]);
    await transcriber.transcribe(PCM, null, undefined, { model: "parakeet-tdt-v3" });
    await transcriber.transcribe(PCM, null, undefined, { model: "parakeet-tdt-v3" });
    expect([engine.loads, engine.loadedPath]).toEqual([1, "/models/parakeet-tdt-v3.gguf"]);
    await transcriber.transcribe(PCM, null, undefined, { model: "whisper-large-v3-turbo" });
    expect([engine.loads, engine.unloads, engine.loadedPath]).toEqual([2, 1, "/models/whisper-large-v3-turbo.gguf"]);
  });

  test("the model defaults to the suggested one and its availability asks that model's file", () => {
    const paths = new Map([[DEFAULT_LOCAL_SPEECH_MODEL_ID, "/t"], ["whisper-tiny", null]]);
    const transcriber = new DriverTranscriber(new FakeEngineDriver(new FakeEngine()), (id) => paths.get(id) ?? null);
    expect(transcriber.availability()).toEqual({ available: true });
    expect(transcriber.availability("whisper-tiny")).toEqual({ available: false, reason: "the speech model is not downloaded" });
  });

  test("a call for a model that is not downloaded is speech_model_missing", async () => {
    await expect(build([], undefined, null).transcriber.transcribe(PCM, null)).rejects.toMatchObject({ code: AiErrorCode.SpeechModelMissing });
  });

  test("the spelling hints reach the engine", async () => {
    const { engine, transcriber } = build(["x"]);
    await transcriber.transcribe(PCM, "en", undefined, { prompt: "Kubernetes, Orca" });
    expect(engine.calls[0]).toMatchObject({ language: "en", prompt: "Kubernetes, Orca" });
  });

  test("a queued call waits for the one before it", async () => {
    const { engine, transcriber } = timed(["one", "two"]);
    const [a, b] = await Promise.all([transcriber.transcribe(PCM, null, undefined, { model: "a" }), transcriber.transcribe(PCM, null, undefined, { model: "b" })]);
    expect([a, b]).toEqual(["one", "two"]);
    expect(engine.loads).toBe(2);
  });

  test("dispose unloads the engine", async () => {
    const { engine, transcriber } = build(["x"]);
    await transcriber.transcribe(PCM, null);
    await transcriber.dispose();
    expect(engine.unloads).toBe(1);
  });
});

describe("the idle unload", () => {
  test("the engine unloads when the timer fires, after the default 15 minutes, and the next call loads again", async () => {
    const { engine, transcriber, timers, fire } = timed(["a", "b"]);
    await transcriber.transcribe(PCM, null);
    expect(timers.at(-1)!.ms).toBe(15 * 60 * 1000);
    fire();
    await Promise.resolve();
    await Promise.resolve();
    expect(engine.unloads).toBe(1);
    expect(transcriber.backend().active).toBeNull();
    await transcriber.transcribe(PCM, null);
    expect(engine.loads).toBe(2);
  });

  test.each([
    { name: "a value in seconds", keepLoadedS: 90, ms: 90_000 },
    { name: "zero unloads right after the phrase", keepLoadedS: 0, ms: 0 },
  ])("keep_loaded_s: $name", async ({ keepLoadedS, ms }) => {
    const { transcriber, timers } = timed(["a"]);
    transcriber.configure({ keepLoadedS });
    await transcriber.transcribe(PCM, null);
    expect(timers.at(-1)!.ms).toBe(ms);
  });

  test("a new value re-arms the timer of a loaded engine, and a call stops it while it runs", async () => {
    const { transcriber, timers } = timed(["a", "b"]);
    await transcriber.transcribe(PCM, null);
    transcriber.configure({ keepLoadedS: 5 });
    expect(timers.at(-1)).toMatchObject({ ms: 5000, live: true });
    expect(timers.filter((timer) => timer.live)).toHaveLength(1);
    await transcriber.transcribe(PCM, null);
    expect(timers.filter((timer) => timer.live)).toHaveLength(1);
  });
});

describe("the GPU setting", () => {
  test("off by default: the engine loads on the CPU", async () => {
    const { engine, transcriber } = timed(["a"]);
    await transcriber.transcribe(PCM, null);
    expect(engine.loadOptions).toEqual([false]);
    expect(transcriber.backend()).toEqual({ useGpu: false, active: "cpu", gpuFallback: null });
  });

  test("on: the engine loads on the GPU and the report says so", async () => {
    const { engine, transcriber } = timed(["a"]);
    transcriber.configure({ useGpu: true });
    await transcriber.transcribe(PCM, null);
    expect(engine.loadOptions).toEqual([true]);
    expect(transcriber.backend()).toEqual({ useGpu: true, active: "gpu", gpuFallback: null });
  });

  test("a GPU load failure falls back to the CPU, keeps the reason, and does not try the GPU again", async () => {
    const { engine, transcriber } = timed(["a", "b"]);
    engine.gpuError = "no vulkan device";
    transcriber.configure({ useGpu: true });
    expect(await transcriber.transcribe(PCM, null)).toBe("a");
    expect(engine.loadOptions).toEqual([true, false]);
    expect(transcriber.backend()).toEqual({ useGpu: true, active: "cpu", gpuFallback: "no vulkan device" });
    await transcriber.transcribe(PCM, null);
    expect(engine.loadOptions).toEqual([true, false]);
  });

  test("turning the setting off and on again tries the GPU again; a change reloads the engine", async () => {
    const { engine, transcriber } = timed(["a", "b", "c"]);
    engine.gpuError = "no vulkan device";
    transcriber.configure({ useGpu: true });
    await transcriber.transcribe(PCM, null);
    transcriber.configure({ useGpu: false });
    transcriber.configure({ useGpu: true });
    expect(transcriber.backend().gpuFallback).toBeNull();
    engine.gpuError = null;
    await transcriber.transcribe(PCM, null);
    expect(engine.loadOptions).toEqual([true, false, true]);
    expect(transcriber.backend().active).toBe("gpu");
  });

  test("a CPU load failure still fails the call", async () => {
    const { engine, transcriber } = timed(["a"]);
    engine.loadError = "corrupt model";
    await expect(transcriber.transcribe(PCM, null)).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed });
  });
});
