// The hand-written alias table of `bun run icons:sync` (docs/AI_ICONS.md): an OpenRouter slug (a lab or a provider, `~` already stripped) that is
// spelled differently on models.dev, or that has no icon of its own on either site, mapped to the id whose icon it should use.
// A row is kept only when its target has an icon (models.dev first, then OpenRouter's `brands/<target>.svg`); otherwise the sync leaves it out
// and lists the slug as missing. Every row was checked against both sites (README of the assets folder). Do not add a row by guess.

export const ICON_ALIASES: Readonly<Record<string, string>> = {
  "x-ai": "xai",
  "meta-llama": "meta",
  mistralai: "mistral",
  "bytedance-seed": "bytedance",
  rekaai: "reka",
  "z-ai": "zai",
  together: "togetherai",
  novita: "novita-ai",
  fireworks: "fireworks-ai",
  "google-ai-studio": "google",
  // a Bedrock provider of this app (`bedrock-eu:eu.anthropic.claude-...`, `bedrock-us:...`) is Amazon Bedrock
  bedrock: "amazon-bedrock",
  "bedrock-eu": "amazon-bedrock",
  "bedrock-us": "amazon-bedrock",
};
