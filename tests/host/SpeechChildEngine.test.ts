import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { DriverTranscriber } from "@agent-harness/host/speech/DriverTranscriber";
import { BUN_BE_BUN_ENV, ChildEngine, ChildEngineDriver, ENGINE_DIR_ENV } from "@agent-harness/host/speech/ChildEngine";

// The real driver's message protocol against a stub worker script (no native engine): round trip, a crash, a hang past the timeout, availability.

const STUB = fileURLToPath(new URL("./SpeechStubWorker.ts", import.meta.url));
// the stub reads its mode from SPEECH_STUB
const engineWith = (mode: string, over: { requestTimeoutMs?: number; maxRestarts?: number } = {}): ChildEngine => new ChildEngine({ command: [process.execPath, STUB], env: { SPEECH_STUB: mode }, ...over });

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

  test("the backend asked for comes back from the load, and the hints reach the child", async () => {
    const engine = engineWith("ok");
    try {
      expect(await engine.load("model.gguf")).toBe("cpu");
      expect(await engine.load("model.gguf", { useGpu: true })).toBe("gpu");
      expect(await engine.transcribe(new Float32Array(10), "en", "Orca")).toBe("10 samples, en, Orca");
    } finally {
      await engine.unload();
    }
  });

  test("a GPU load the child refuses falls back to a CPU load in the transcriber, with the reason", async () => {
    const transcriber = new DriverTranscriber({ name: "stub", availability: () => ({ available: true }), create: () => engineWith("gpufail") }, () => "model.gguf");
    transcriber.configure({ useGpu: true });
    try {
      expect(await transcriber.transcribe(new Float32Array(10), null)).toBe("10 samples, auto");
      expect(transcriber.backend()).toEqual({ useGpu: true, active: "cpu", gpuFallback: "no gpu device" });
    } finally {
      await transcriber.dispose();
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
      await expect(engine.transcribe(new Float32Array(10), null)).rejects.toMatchObject({ code: AiErrorCode.SpeechEngineFailed, message: expect.stringContaining("vulkan device lost") });
      expect(exits).toEqual([3]);
    } finally {
      await engine.unload();
    }
  });
});

describe("ChildEngine lifecycle", () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  test("unload ends the child process", async () => {
    const engine = engineWith("pid");
    await engine.load("model.gguf");
    const pid = Number(await engine.transcribe(new Float32Array(1), null));
    expect(alive(pid)).toBe(true);
    await engine.unload();
    expect(alive(pid)).toBe(false);
  });

  test("after the restart cap the engine gives up", async () => {
    const engine = engineWith("crash", { maxRestarts: 2 });
    try {
      await engine.load("model.gguf");
      const attempts: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        await engine.transcribe(new Float32Array(1), null).catch((error: Error) => attempts.push(error.message));
      }
      expect(attempts).toHaveLength(4);
      expect(attempts[3]).toMatch(/keeps crashing/);
    } finally {
      await engine.unload();
    }
  });
});

describe("ChildEngineDriver availability", () => {
  const ENGINE = join("res", "speech-engine", "linux-x64");
  const complete = new Set(["transcribe-cpp", "koffi", "@transcribe-cpp/linux-x64-cpu-vulkan"].map((name) => join(ENGINE, "node_modules", ...name.split("/"), "package.json")).concat(join(ENGINE, "worker.js")));
  const installed = (): string => "engine/index.js";
  const missing = (): string => {
    throw new Error("not installed");
  };
  const base = { platform: "linux", arch: "x64", environment: {}, execPath: "bun", exists: () => false, resolvePackage: missing };
  test.each([
    { name: "windows arm64 has no engine", over: { platform: "win32", arch: "arm64", resolvePackage: installed }, available: false, reason: /no speech engine is published for win32 arm64/ },
    { name: "the resource folder (option) is found", over: { engineDir: ENGINE, exists: (path: string) => complete.has(path) }, available: true, reason: null },
    { name: "the resource folder (env var) is found", over: { environment: { [ENGINE_DIR_ENV]: ENGINE }, exists: (path: string) => complete.has(path) }, available: true, reason: null },
    { name: "an incomplete resource folder is not enough", over: { engineDir: ENGINE, exists: (path: string) => complete.has(path) && !path.endsWith("worker.js") }, available: false, reason: /looked in res.*node_modules/ },
    { name: "node_modules is found in development", over: { resolvePackage: installed }, available: true, reason: null },
    { name: "nothing found says where it looked", over: { engineDir: ENGINE }, available: false, reason: /was not found \(looked in res.*, node_modules\)/ },
  ])("$name", ({ over, available, reason }) => {
    const result = new ChildEngineDriver({ ...base, ...over }).availability();
    expect(result.available).toBe(available);
    if (!result.available) {
      expect(result.reason).toMatch(reason as RegExp);
    }
  });
});

describe("ChildEngineDriver launch", () => {
  const found = { platform: "linux", arch: "x64", engineDir: "res", exists: () => true };
  const optionsOf = (engine: unknown): { command?: string[]; cwd?: string; env?: Record<string, string> } => (engine as { options: { command?: string[]; cwd?: string; env?: Record<string, string> } }).options;
  test("Windows loads the packaged DLLs from the shallow native directory", () => {
    const options = optionsOf(new ChildEngineDriver({ ...found, platform: "win32", execPath: "bun.exe", env: { TRANSCRIBE_LIBRARY: "unrelated.dll" } }).create());
    expect(options.env?.TRANSCRIBE_LIBRARY).toBe(resolve("res", "native", "transcribe.dll"));
  });
  test.each([
    { name: "Bun runs worker.js in the engine folder", execPath: "/x/bun", bunAsEnv: undefined },
    { name: "a compiled sidecar re-enters itself as Bun", execPath: "/x/sidecar", bunAsEnv: "1" },
  ])("$name", ({ execPath, bunAsEnv }) => {
    const options = optionsOf(new ChildEngineDriver({ ...found, execPath }).create());
    expect(options.command).toEqual([execPath, join("res", "worker.js")]);
    expect(options.cwd).toBe("res");
    expect(options.env?.[BUN_BE_BUN_ENV]).toBe(bunAsEnv);
  });
});
