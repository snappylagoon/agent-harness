/**
 * The Ollama wire shapes the converter reads and writes. Ollama keeps its own snake_case names; the objects stay loose
 * (`OllamaWire`) because the server adds fields between versions and the converter reads only the ones it knows.
 */

/** An Ollama wire object. */
export type OllamaWire = Record<string, unknown>;

/** The converter's id and the protocol id of a provider row that uses it: one spelling. */
export const OLLAMA_CONVERTER_ID = "ollama";

/** The `format` a reasoning detail carries when Ollama wrote the thinking. */
export const OLLAMA_REASONING_FORMAT = "ollama";

/** What a failed Ollama call looks like to the converter: the status, the body text and the model asked for. */
export type OllamaFailure = {
  readonly status: number;
  readonly text: string;
  readonly modelId: string;
};

export function ollamaRecord(value: unknown): OllamaWire {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as OllamaWire) : {};
}
