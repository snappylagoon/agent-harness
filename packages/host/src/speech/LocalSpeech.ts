import { join } from "node:path";

import type { LocalTranscriber } from "@agent-harness/core";

import { ChildEngineDriver } from "./ChildEngine";
import type { ChildEngineDriverOptions } from "./ChildEngine";
import { DriverTranscriber } from "./DriverTranscriber";
import type { SpeechEngineDriver } from "./Engine";
import { ModelManager } from "./ModelManager";
import type { ModelManagerOptions } from "./ModelManager";

export type LocalSpeechOptions = {
  /** The data folder: the model lives under `<dataDir>/speech/models`. */
  readonly dataDir: string;
  /** The packaged engine folder; else the `AGENT_HARNESS_ENGINE_DIR` env var; else node_modules (development). */
  readonly engineDir?: string;
  /** Injected in tests: a driver that is not the child driver. */
  readonly driver?: SpeechEngineDriver;
  /** Injected in tests: the model manager's fetch and entry. */
  readonly model?: Pick<ModelManagerOptions, "fetch" | "entry">;
  /** Injected in tests: more options of the child driver. */
  readonly child?: ChildEngineDriverOptions;
};

export type LocalSpeech = {
  /** The port the host mounts (`HostOptions.localTranscriber`); it has `dispose()`, which ends the engine child. */
  readonly transcriber: LocalTranscriber & { dispose(): Promise<void> };
  /** The pinned model's download and state. Nothing is fetched until `download(true)`. */
  readonly models: ModelManager;
};

/** The real local speech stack: the bundled engine in a child process, the model manager on `<dataDir>/speech`, and the port over both. */
export function createLocalSpeech(options: LocalSpeechOptions): LocalSpeech {
  const models = new ModelManager({ dataDir: options.dataDir, ...options.model });
  const driver = options.driver ?? new ChildEngineDriver({ ...options.child, ...(options.engineDir === undefined ? {} : { engineDir: options.engineDir }) });
  return { transcriber: new DriverTranscriber(driver, () => models.modelPath()), models };
}

/** The folder the speech files live in (`<dataDir>/speech`). */
export function speechDir(dataDir: string): string {
  return join(dataDir, "speech");
}
