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
  readonly dataDir: string;
  readonly engineDir?: string;
  readonly driver?: SpeechEngineDriver;
  readonly model?: Pick<ModelLibraryOptions, "fetch" | "entries">;
  readonly transcriber?: DriverTranscriberOptions;
  readonly child?: ChildEngineDriverOptions;
};

export type LocalSpeech = {
  readonly transcriber: LocalTranscriber & EngineControl & { dispose(): Promise<void> };
  readonly models: ModelLibrary;
};

export function createLocalSpeech(options: LocalSpeechOptions): LocalSpeech {
  const models = new ModelLibrary({ dataDir: options.dataDir, ...options.model });
  const driver = options.driver ?? new ChildEngineDriver({ ...options.child, ...(options.engineDir === undefined ? {} : { engineDir: options.engineDir }) });
  return { transcriber: new DriverTranscriber(driver, (modelId) => models.modelPath(modelId), options.transcriber), models };
}

export function speechDir(dataDir: string): string {
  return join(dataDir, "speech");
}
