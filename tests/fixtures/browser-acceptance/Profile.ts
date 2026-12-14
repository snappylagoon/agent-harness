/** Closed task-only profile selected from the existing reference-only deployment configuration. */
export const ACCEPTANCE_PROFILE = {
  model: "deepseek:deepseek-flash", providerId: "deepseek", protocol: "openai", wireId: "deepseek-flash", labModelId: "deepseek/deepseek-flash", key: "deepseekFlash",
  reference: "secret:env:DEEPSEEK_API_KEY", secretEnvironment: "DEEPSEEK_API_KEY",
  connection: { base_url: "https://api.deepseek.com", dialect: "deepseek", max_tokens_field: "max_tokens", attempts: 1, read_timeout: 60 },
  contextCeiling: 1_048_576, completionCeiling: 393_216, outputCeiling: 8192,
} as const;
