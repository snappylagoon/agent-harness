
export type OllamaWire = Record<string, unknown>;

export const OLLAMA_CONVERTER_ID = "ollama";

export const OLLAMA_REASONING_FORMAT = "ollama";

export type OllamaFailure = {
  readonly status: number;
  readonly text: string;
  readonly modelId: string;
};

export function ollamaRecord(value: unknown): OllamaWire {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as OllamaWire) : {};
}
