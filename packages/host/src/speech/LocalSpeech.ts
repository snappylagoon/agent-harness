import { join } from "node:path";

import type { LocalTranscriber } from "@agent-harness/core";

import { ChildEngineDriver } from "./ChildEngine";
import type { ChildEngineDriverOptions } from "./ChildEngine";
import { DriverTranscriber } from "./DriverTranscriber";
import type { DriverTranscriberOptions, EngineControl } from "./DriverTranscriber";
import type { SpeechEngineDriver } from "./Engine";
import { ModelLibrary } from "./ModelLibrary";
import type { ModelLibraryOptions } from "./ModelLibrary";

export type LocalSpeechOptions = {
  /** The data folder: the model lives under `<dataDir>/speech/models`. */
  readonly dataDir: string;
  /** The packaged engine folder; else the `AGENT_HARNESS_ENGINE_DIR` env var; else node_modules (development). */
  readonly engineDir?: string;
  /** Injected in tests: a driver that is not the child driver. */
  readonly driver?: SpeechEngineDriver;
  /** Injected in tests: the model library's fetch and entries. */
  readonly model?: Pick<ModelLibraryOptions, "fetch" | "entries">;
  /** Injected in tests: the idle timer of the transcriber. */
  readonly transcriber?: DriverTranscriberOptions;
  /** Injected in tests: more options of the child driver. */
  readonly child?: ChildEngineDriverOptions;
};

export type LocalSpeech = {
  /** The port the host mounts (`HostOptions.localTranscriber`); it has `dispose()`, which ends the engine child. */
  readonly transcriber: LocalTranscriber & EngineControl & { dispose(): Promise<void> };
  /** One download machine per catalogue model, and the state of each. Nothing is fetched until `download(true)` of one. */
  readonly models: ModelLibrary;
};

/** The real local speech stack: the bundled engine in a child process, the model library on `<dataDir>/speech`, and the port over both. */
export function createLocalSpeech(options: LocalSpeechOptions): LocalSpeech {
  const models = new ModelLibrary({ dataDir: options.dataDir, ...options.model });
  const driver = options.driver ?? new ChildEngineDriver({ ...options.child, ...(options.engineDir === undefined ? {} : { engineDir: options.engineDir }) });
  return { transcriber: new DriverTranscriber(driver, (modelId) => models.modelPath(modelId), options.transcriber), models };
}

/** The folder the speech files live in (`<dataDir>/speech`). */
export function speechDir(dataDir: string): string {
  return join(dataDir, "speech");
}
