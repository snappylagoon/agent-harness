import { AiErrorCode } from "@agent-harness/core";

import { MODEL_CATALOGUE } from "./Catalogue";
import type { ModelEntry } from "./Catalogue";
import { SpeechError } from "./Engine";
import { ModelManager } from "./ModelManager";

export type ModelLibraryOptions = {
  readonly dataDir: string;
  readonly fetch?: typeof fetch;
  readonly entries?: readonly ModelEntry[];
};

export class ModelLibrary {
  private readonly managers = new Map<string, ModelManager>();

  constructor(options: ModelLibraryOptions) {
    for (const entry of options.entries ?? MODEL_CATALOGUE) {
      this.managers.set(entry.id, new ModelManager({ dataDir: options.dataDir, entry, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) }));
    }
  }

  list(): readonly ModelManager[] {
    return [...this.managers.values()];
  }

  find(modelId: string): ModelManager | undefined {
    return this.managers.get(modelId);
  }

  get(modelId: string): ModelManager {
    const manager = this.managers.get(modelId);
    if (manager === undefined) {
      throw new SpeechError(AiErrorCode.InvalidInput, `no speech model ${modelId}`);
    }
    return manager;
  }

  modelPath(modelId: string): string | null {
    return this.managers.get(modelId)?.modelPath() ?? null;
  }

  async idle(): Promise<void> {
    await Promise.all(this.list().map((manager) => manager.idle()));
  }
}
