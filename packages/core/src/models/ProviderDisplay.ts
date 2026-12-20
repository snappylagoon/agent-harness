const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  deepseek: "DeepSeek", openrouter: "OpenRouter", openai: "OpenAI", bedrock: "Amazon Bedrock",
  anthropic: "Anthropic", ollama: "Ollama", xai: "xAI", zai: "Z.ai", qwen: "Qwen", moonshotai: "Moonshot",
};

export function providerDisplayName(providerId: string): string {
  return Object.hasOwn(PROVIDER_NAMES, providerId) ? PROVIDER_NAMES[providerId]! : providerId;
}
