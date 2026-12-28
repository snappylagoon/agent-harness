import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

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

const MIN_SAMPLES = 400;
const WARM_UP_SAMPLES = 8000;

async function handle(request: EngineRequest): Promise<EngineReply> {
  switch (request.op) {
    case EngineOp.Load: {
      const library = process.env["TRANSCRIBE_LIBRARY"];
      const resources = library === undefined || library === "" ? undefined : dirname(library);
      if (process.platform === "win32" && resources !== undefined && existsSync(join(resources, "koffi", `${process.platform}_${process.arch}`, "koffi.node"))) {
        (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath = resources;
      }
      engine = (await import(request.modulePath ?? "transcribe-cpp")) as Engine;
      await engine.initialize();
      model = await engine.TranscribeModel.load(request.modelPath, { backend: request.useGpu ? "auto" : "cpu" });
      session = model.createSession({});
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
  process.exit(0);
}

if (import.meta.main) {
  void main();
}
