export const HarnessId = {
  ClaudeCode: "claude_code",
  Codex: "codex",
  Grok: "grok",
  Antigravity: "antigravity",
} as const;
export type HarnessId = (typeof HarnessId)[keyof typeof HarnessId];

export const HARNESS_IDS = [HarnessId.ClaudeCode, HarnessId.Codex, HarnessId.Grok, HarnessId.Antigravity] as const;

export const HarnessAvailability = {
  Missing: "missing",
  Outdated: "outdated",
  SignedOut: "signed_out",
  Ready: "ready",
  UnsupportedVersion: "unsupported_version",
} as const;
export type HarnessAvailability = (typeof HarnessAvailability)[keyof typeof HarnessAvailability];

export const HARNESS_AVAILABILITIES = [
  HarnessAvailability.Missing,
  HarnessAvailability.Outdated,
  HarnessAvailability.SignedOut,
  HarnessAvailability.Ready,
  HarnessAvailability.UnsupportedVersion,
] as const;
