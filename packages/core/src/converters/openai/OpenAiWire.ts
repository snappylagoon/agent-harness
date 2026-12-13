/**
 * The OpenAI Chat Completions wire, as the converter reads it. The server is OpenAI or any server that speaks its shape
 * (vLLM, LM Studio, llama.cpp), or OpenRouter itself, which is the chat shape; objects stay loose because compatible
 * servers leave fields out.
 */

export type OpenAiWire = Record<string, unknown>;

/** Compatible servers with additional request semantics. */
export const OpenAiDialect = { DeepSeek: "deepseek" } as const;
export type OpenAiDialect = (typeof OpenAiDialect)[keyof typeof OpenAiDialect];

/** The two flavours: OpenAI's own shape (and servers that copy it), and OpenRouter, whose shape is the chat shape. */
export const OpenAiFlavour = { OpenAi: "openai", OpenRouter: "openrouter" } as const;
export type OpenAiFlavour = (typeof OpenAiFlavour)[keyof typeof OpenAiFlavour];

/** What a failed call looks like to the converter: the status and the body, parsed when it was JSON. */
export type OpenAiFailure = {
  readonly status: number;
  readonly body: unknown;
};

export function openAiRecord(value: unknown): OpenAiWire {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as OpenAiWire) : {};
}
