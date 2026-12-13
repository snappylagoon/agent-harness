// What one Claude model can do, read from its id as the Anthropic API spells it (`claude-opus-4-6`, no `anthropic.` prefix).
// The generation table is the one Bedrock uses (`bindings/bedrock/Claude.ts`): Claude's abilities follow its generation, not
// the platform that serves it. This module is the direct-id variant of that parser and nothing else.
import { ClaudeGeneration, claudeProfile } from "../../bindings/bedrock/Claude";
import type { ClaudeProfile } from "../../bindings/bedrock/Claude";

export { ClaudeGeneration };
export type { ClaudeProfile };

const BEDROCK_PREFIX = "anthropic.";

/**
 * The profile of a direct Anthropic model id; `null` for anything that is not Claude. A Vertex id carries `@<date>` after the
 * model; a Bedrock id carries the prefix the parser requires, so it is added when missing.
 */
export function anthropicProfile(modelId: string): ClaudeProfile | null {
  const bare = modelId.split("@")[0] as string;
  return claudeProfile(bare.startsWith(BEDROCK_PREFIX) ? bare : `${BEDROCK_PREFIX}${bare}`);
}

/** The `max_tokens` a request gets when the caller names none: the API requires one. [U: per-model output caps] */
export const DEFAULT_MAX_TOKENS = 16384;

/** Negative below `major.minor`, zero at it, positive above. */
export function versionCompare(profile: ClaudeProfile, major: number, minor: number): number {
  return profile.version[0] === major ? profile.version[1] - minor : profile.version[0] - major;
}

/** Claude 4.1 and later take `temperature` or `top_p`, not both. */
export function exclusiveSampling(profile: ClaudeProfile): boolean {
  return versionCompare(profile, 4, 1) >= 0;
}
