
export type OpenAiWire = Record<string, unknown>;

export const OpenAiDialect = { DeepSeek: "deepseek" } as const;
export type OpenAiDialect = (typeof OpenAiDialect)[keyof typeof OpenAiDialect];

export const OpenAiFlavour = { OpenAi: "openai", OpenRouter: "openrouter" } as const;
export type OpenAiFlavour = (typeof OpenAiFlavour)[keyof typeof OpenAiFlavour];

export type OpenAiFailure = {
  readonly status: number;
  readonly body: unknown;
};

export function openAiRecord(value: unknown): OpenAiWire {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as OpenAiWire) : {};
}
