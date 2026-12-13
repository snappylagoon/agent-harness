/**
 * What an agent remembers across conversations, recalled by what it is asked. `key` scopes what is remembered: one
 * agent's memory, one person's, as the host decides.
 */
export interface IAiMemoryStore {
  /** What is remembered under `key` that bears on `query`, most relevant first, at most `limit`. */
  recall(key: string, query: string, limit: number): Promise<string[]>;

  /** Remember `text` under `key`. */
  save(key: string, text: string): Promise<void>;
}

/** The Python name of the port. */
export type AiMemoryStore = IAiMemoryStore;
