import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { ChildEngine, ChildEngineDriver } from "@agent-harness/host/speech/ChildEngine";

// The real driver's message protocol against a stub worker script (no native engine): round trip, a crash, a hang past the timeout, availability.

const STUB = fileURLToPath(new URL("./SpeechStubWorker.ts", import.meta.url));
// the stub reads its mode from SPEECH_STUB
const engineWith = (mode: string, over: { requestTimeoutMs?: number } = {}): ChildEngine => new ChildEngine({ command: [process.execPath, STUB], env: { SPEECH_STUB: mode }, ...over });

describe("ChildEngine", () => {
  test("a request round-trips through the child", async () => {
    const engine = engineWith("ok");
    try {
      await engine.load("model.gguf");
      expect(await engine.transcribe(new Float32Array(1600), "en")).toBe("1600 samples, en");
      expect(await engine.transcribe(new Float32Array(10), null)).toBe("10 samples, auto");
    } finally {
      await engine.unload();
    }
  });

  test("a hung child is killed at the timeout and reported as speech_engine_failed", async () => {
    const engine = engineWith("hang", { requestTimeoutMs: 300 });
    try {
      await engine.load("model.gguf");
      await expect(engine.transcribe(new Float32Array(10), null)).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed });
    } finally {
      await engine.unload();
    }
  });

  test("a crashed child fails the request and tells the listener", async () => {
    const engine = engineWith("crash");
    const exits: number[] = [];
    engine.onExit((exit) => exits.push(exit.code ?? -1));
    try {
      await engine.load("model.gguf");
      await expect(engine.transcribe(new Float32Array(10), null)).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed });
      expect(exits).toEqual([3]);
    } finally {
      await engine.unload();
    }
  });
});

describe("ChildEngineDriver availability", () => {
  const installed = (): string => "engine/index.js";
  const missing = (): string => {
    throw new Error("not installed");
  };
  test.each([
    { name: "windows arm64 has no engine", platform: "win32", arch: "arm64", resolve: installed, available: false, reason: /no speech engine is published for win32 arm64/ },
    { name: "a supported target without the package", platform: "linux", arch: "x64", resolve: missing, available: false, reason: /not installed/ },
    { name: "a supported target with the package", platform: "darwin", arch: "arm64", resolve: installed, available: true, reason: null },
  ])("$name", ({ platform, arch, resolve, available, reason }) => {
    const result = new ChildEngineDriver({ dataDir: "no-such-data-dir", platform, arch, resolvePackage: resolve }).availability();
    expect(result.available).toBe(available);
    if (!result.available) {
      expect(result.reason).toMatch(reason as RegExp);
    }
  });
});
