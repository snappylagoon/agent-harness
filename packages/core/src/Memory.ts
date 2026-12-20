export interface IAiMemoryStore {
  recall(key: string, query: string, limit: number): Promise<string[]>;

  save(key: string, text: string): Promise<void>;
}

export type AiMemoryStore = IAiMemoryStore;
