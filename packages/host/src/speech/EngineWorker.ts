// The engine child process (entered with `bun EngineWorker.ts`, or re-entering the compiled sidecar): it loads transcribe-cpp with the CPU
// backend (the GPU backend only when the load asks for it: the host falls back to a CPU load when that fails) and answers the requests of `EngineProtocol.ts` one at a time. It is the only file that imports the native engine.
// Bundled to `worker.js` in the engine folder by `scripts/PackageEngine.ts`; `transcribe-cpp` and `koffi` stay external and resolve from there.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { EngineBackend, EngineOp, LineSplitter, encodeLine, pcmFromB64 } from "./EngineProtocol";
import type { EngineReply, EngineRequest } from "./EngineProtocol";

type Session = { run(pcm: Float32Array, options: Record<string, unknown>): Promise<{ text: string }> };
type Model = {
  createSession(options: Record<string, unknown>): Session;
  capabilities: { languages: readonly string[] };
  device?: { deviceType: string };
  supports?(feature: string): boolean;
  accepts?(family: Record<string, unknown>): boolean;
  dispose?(): void;
};
type Engine = { initialize(options?: Record<string, unknown>): Promise<void>; TranscribeModel: { load(path: string, options?: Record<string, unknown>): Promise<Model> } };

let engine: Engine | null = null;
let model: Model | null = null;
let session: Session | null = null;

const reply = (message: EngineReply): void => {
  process.stdout.write(encodeLine(message));
};

/** The shortest audio the engine takes (25 ms at 16 kHz), and the length of the warm-up run after a load (0.5 s of silence). */
const MIN_SAMPLES = 400;
const WARM_UP_SAMPLES = 8000;

async function handle(request: EngineRequest): Promise<EngineReply> {
  switch (request.op) {
    case EngineOp.Load: {
      const resources = join(import.meta.dir, "native");
      if (process.platform === "win32" && existsSync(join(resources, "koffi", `${process.platform}_${process.arch}`, "koffi.node"))) {
        // Koffi supports a resourcesPath lookup. Keep its native addon below MAX_PATH too.
        (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath = resources;
      }
      engine = (await import(request.modulePath ?? "transcribe-cpp")) as Engine;
      await engine.initialize();
      model = await engine.TranscribeModel.load(request.modelPath, { backend: request.useGpu ? "auto" : "cpu" });
      session = model.createSession({});
      // The first run on a GPU builds its pipelines (8 to 28 s measured): do it inside the load, where the long load timeout applies, not in the first phrase.
      await session.run(new Float32Array(WARM_UP_SAMPLES), { timestamps: "none" }).catch(() => undefined);
      const type = model.device?.deviceType;
      return { id: request.id, ok: true, backend: type === "gpu" || type === "igpu" ? EngineBackend.Gpu : EngineBackend.Cpu };
    }
    case EngineOp.Transcribe: {
      if (model === null || session === null) {
        return { id: request.id, ok: false, error: "no model is loaded" };
      }
      const audio = pcmFromB64(request.pcmB64);
      if (audio.length < MIN_SAMPLES) {
        // The engine refuses audio shorter than 400 samples ("invalid argument"): that is silence to a person, not a failure.
        return { id: request.id, ok: true, text: "" };
      }
      const wanted = request.language;
      const languages = model.capabilities.languages;
      const language = wanted === null ? undefined : (languages.find((code) => code === wanted) ?? languages.find((code) => code.startsWith(`${wanted}-`)));
      const result = await session.run(audio, { timestamps: "none", ...(language === undefined ? {} : { language }), ...spellingHints(model, request.prompt) });
      return { id: request.id, ok: true, text: result.text };
    }
    case EngineOp.Unload:
      model?.dispose?.();
      model = null;
      session = null;
      return { id: request.id, ok: true };
  }
}

/**
 * The person's spelling hints (a prompt of terms) as the loaded model takes them: the `vocabulary` option of a model with that feature (Parakeet),
 * else the whisper initial prompt, else nothing (a model with neither ignores the hints). Needs a device with the real engine to prove (docs/DICTATION.md).
 */
function spellingHints(loaded: Model, prompt: string | null): Record<string, unknown> {
  if (prompt === null || prompt === "") {
    return {};
  }
  if (loaded.supports?.("vocabulary") === true) {
    return { vocabulary: prompt.split(",").map((term) => term.trim()).filter((term) => term !== "") };
  }
  const whisper = { kind: "whisper", initialPrompt: prompt };
  return loaded.supports?.("initial_prompt") === true && loaded.accepts?.(whisper) === true ? { family: whisper } : {};
}

async function main(): Promise<void> {
  const lines = new LineSplitter();
  for await (const chunk of Bun.stdin.stream()) {
    for (const line of lines.push(chunk)) {
      const request = JSON.parse(line) as EngineRequest;
      try {
        reply(await handle(request));
      } catch (error) {
        reply({ id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  // stdin closed: the parent is gone or unloaded this engine, so the process ends (no orphan holds the model)
  process.exit(0);
}

if (import.meta.main) {
  void main();
}
