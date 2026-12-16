import { AiErrorCode } from "@agent-harness/core";

import { MODEL_CATALOGUE } from "./Catalogue";
import type { ModelEntry } from "./Catalogue";
import { SpeechError } from "./Engine";
import { ModelManager } from "./ModelManager";

export type ModelLibraryOptions = {
  /** The data folder; a model lives in `<dataDir>/speech/models/<revision>/<file>`. */
  readonly dataDir: string;
  /** Injected in tests: no real network there. */
  readonly fetch?: typeof fetch;
  /** The models to manage (default: the whole catalogue). Tests give a small pinned entry. */
  readonly entries?: readonly ModelEntry[];
};

/**
 * One `ModelManager` (one download machine) per catalogue model. The machines are independent: starting the download of one never touches
 * another, and several may download at the same time (no queue: the person chooses, and each streams to its own part file). Remove and cancel
 * act on one model.
 */
export class ModelLibrary {
  private readonly managers = new Map<string, ModelManager>();

  constructor(options: ModelLibraryOptions) {
    for (const entry of options.entries ?? MODEL_CATALOGUE) {
      this.managers.set(entry.id, new ModelManager({ dataDir: options.dataDir, entry, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) }));
    }
  }

  /** The models in catalogue order, each with its machine. */
  list(): readonly ModelManager[] {
    return [...this.managers.values()];
  }

  /** The manager of a model id; `undefined` for an id that is not in the catalogue. */
  find(modelId: string): ModelManager | undefined {
    return this.managers.get(modelId);
  }

  /** The manager of a model id, or `invalid_input` (an unknown id). */
  get(modelId: string): ModelManager {
    const manager = this.managers.get(modelId);
    if (manager === undefined) {
      throw new SpeechError(AiErrorCode.InvalidInput, `no speech model ${modelId}`);
    }
    return manager;
  }

  /** The path of a verified model, or null while it is not ready (or unknown). */
  modelPath(modelId: string): string | null {
    return this.managers.get(modelId)?.modelPath() ?? null;
  }

  /** Resolves when every running download has ended (tests and a clean stop). */
  async idle(): Promise<void> {
    await Promise.all(this.list().map((manager) => manager.idle()));
  }
}
