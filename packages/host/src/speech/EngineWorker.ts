// The engine child process (entered with `bun EngineWorker.ts`, or re-entering the compiled sidecar): it loads transcribe-cpp with the CPU
// backend forced first and answers the requests of `EngineProtocol.ts` one at a time. It is the only file that imports the native engine.
// Bundled to `worker.js` in the engine folder by `scripts/PackageEngine.ts`; `transcribe-cpp` and `koffi` stay external and resolve from there.
import { EngineOp, LineSplitter, encodeLine, pcmFromB64 } from "./EngineProtocol";
import type { EngineReply, EngineRequest } from "./EngineProtocol";

type Session = { run(pcm: Float32Array, options: Record<string, unknown>): Promise<{ text: string }> };
type Model = { createSession(options: Record<string, unknown>): Session; capabilities: { languages: readonly string[] }; dispose?(): void };
type Engine = { initialize(options?: Record<string, unknown>): Promise<void>; TranscribeModel: { load(path: string, options?: Record<string, unknown>): Promise<Model> } };

let engine: Engine | null = null;
let model: Model | null = null;
let session: Session | null = null;

const reply = (message: EngineReply): void => {
  process.stdout.write(encodeLine(message));
};

async function handle(request: EngineRequest): Promise<EngineReply> {
  switch (request.op) {
    case EngineOp.Load: {
      engine = (await import(request.modulePath ?? "transcribe-cpp")) as Engine;
      await engine.initialize({ backend: "cpu" });
      model = await engine.TranscribeModel.load(request.modelPath, { backend: "cpu" });
      session = model.createSession({});
      return { id: request.id, ok: true };
    }
    case EngineOp.Transcribe: {
      if (model === null || session === null) {
        return { id: request.id, ok: false, error: "no model is loaded" };
      }
      const wanted = request.language;
      const languages = model.capabilities.languages;
      const language = wanted === null ? undefined : (languages.find((code) => code === wanted) ?? languages.find((code) => code.startsWith(`${wanted}-`)));
      const result = await session.run(pcmFromB64(request.pcmB64), { timestamps: "none", ...(language === undefined ? {} : { language }) });
      return { id: request.id, ok: true, text: result.text };
    }
    case EngineOp.Unload:
      model?.dispose?.();
      model = null;
      session = null;
      return { id: request.id, ok: true };
  }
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
