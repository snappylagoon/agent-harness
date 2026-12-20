import { ClaudeGeneration, claudeProfile } from "../../bindings/bedrock/Claude";
import type { ClaudeProfile } from "../../bindings/bedrock/Claude";

export { ClaudeGeneration };
export type { ClaudeProfile };

const BEDROCK_PREFIX = "anthropic.";

export function anthropicProfile(modelId: string): ClaudeProfile | null {
  const bare = modelId.split("@")[0] as string;
  return claudeProfile(bare.startsWith(BEDROCK_PREFIX) ? bare : `${BEDROCK_PREFIX}${bare}`);
}

export const DEFAULT_MAX_TOKENS = 16384;

export function versionCompare(profile: ClaudeProfile, major: number, minor: number): number {
  return profile.version[0] === major ? profile.version[1] - minor : profile.version[0] - major;
}

export function exclusiveSampling(profile: ClaudeProfile): boolean {
  return versionCompare(profile, 4, 1) >= 0;
}
