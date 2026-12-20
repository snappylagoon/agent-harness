import type { HarnessModelLimits, HarnessModelSource, HarnessModelTokenLimit } from "./Descriptors";

type DocumentedLimits = {
  readonly contextTokens?: number;
  readonly maxPromptTokens?: number;
  readonly maxOutputTokens?: number;
};

// Documented model limits used by the subscription harnesses (provider model metadata read 2026-12-20: OpenAI, Anthropic,
// Google and xAI). Limits are keyed by the exact model id the harness advertises; an id not listed stays unknown.
const DOCUMENTED: Readonly<Record<string, DocumentedLimits>> = {
  // OpenAI models offered by the Codex account route (models.dev `openai` limits).
  "gpt-6.3-astra": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-6.2-astra": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-6.2-sol": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-6.1-terra": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-6.1-sol": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-6-astra": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-6-sol": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-6-luna": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-5.6": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-5.6-sol": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-5.6-terra": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },
  "gpt-5.6-luna": { contextTokens: 1050000, maxPromptTokens: 922000, maxOutputTokens: 128000 },

  // Anthropic models offered by Claude Code, Antigravity and the descriptor aliases.
  "claude-opus-5-5": { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  "claude-sonnet-5-5": { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  "claude-haiku-5-5": { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  "claude-sonnet-4-6": { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  "claude-haiku-4-5": { contextTokens: 200000, maxPromptTokens: 200000, maxOutputTokens: 64000 },
  "claude-opus-5": { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  "claude-sonnet-5": { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  fable: { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  sonnet: { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  opus: { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },
  haiku: { contextTokens: 1000000, maxPromptTokens: 1000000, maxOutputTokens: 128000 },

  // Google models offered by Antigravity (models.dev `google` limits).
  "gemini-4-neon": { contextTokens: 1048576, maxPromptTokens: 1048576, maxOutputTokens: 65536 },
  "gemini-4-carbon": { contextTokens: 1048576, maxPromptTokens: 1048576, maxOutputTokens: 32768 },
  "gemini-helium": { contextTokens: 1048576, maxPromptTokens: 1048576, maxOutputTokens: 65536 },
  "gemini-4-hydrogen": { contextTokens: 1048576, maxPromptTokens: 1048576, maxOutputTokens: 65536 },
  "gemini-4-argon": { contextTokens: 1048576, maxPromptTokens: 1048576, maxOutputTokens: 32768 },
  "gemini-pro-orchestrator-neon": { contextTokens: 1048576, maxPromptTokens: 1048576, maxOutputTokens: 65536 },
  "gemini-pro-orchestrator": { contextTokens: 1048576, maxPromptTokens: 1048576, maxOutputTokens: 32768 },
  "gemini-pro-orchestrator-argon": { contextTokens: 1048576, maxPromptTokens: 1048576, maxOutputTokens: 32768 },

  // xAI models offered by the Grok harness.
  "grok-4.7": { contextTokens: 500000, maxPromptTokens: 500000, maxOutputTokens: 64000 },
  "grok-4.6": { contextTokens: 500000, maxPromptTokens: 500000, maxOutputTokens: 64000 },
  "grok-4.5": { contextTokens: 500000, maxPromptTokens: 500000, maxOutputTokens: 64000 },
};

const RETRIEVED_AT = "2026-12-20T00:00:00.000Z";
const EFFORT_SUFFIX = /-(?:none|minimal|low|medium|high|xhigh|max)$/;

export function documentedHarnessModelLimits(modelId: string): DocumentedLimits | undefined {
  return DOCUMENTED[modelId] ?? DOCUMENTED[modelId.replace(EFFORT_SUFFIX, "")];
}

/** Limits for an exact model identity the harness advertises; valid provenance names that same model id. */
export function harnessModelLimits(modelId: string, kind: HarnessModelSource, harnessVersion?: string): HarnessModelLimits | undefined {
  const values = documentedHarnessModelLimits(modelId);
  if (values === undefined) return undefined;
  const limit = (value: number | undefined, field: string): HarnessModelTokenLimit | undefined =>
    value === undefined ? undefined : { value, source: { kind, field, modelId, retrievedAt: RETRIEVED_AT, scope: "installed_model", ...(harnessVersion === undefined ? {} : { harnessVersion }) } };
  const contextTokens = limit(values.contextTokens, "max_context_tokens");
  const maxPromptTokens = limit(values.maxPromptTokens, "max_prompt_tokens");
  const maxOutputTokens = limit(values.maxOutputTokens, "max_output_tokens");
  if (contextTokens === undefined && maxPromptTokens === undefined && maxOutputTokens === undefined) return undefined;
  return {
    ...(contextTokens === undefined ? {} : { contextTokens }),
    ...(maxPromptTokens === undefined ? {} : { maxPromptTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
  };
}
