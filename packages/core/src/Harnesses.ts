export const HarnessId = {
  ClaudeCode: "claude_code",
  Codex: "codex",
  Grok: "grok",
  Antigravity: "antigravity",
} as const;
export type HarnessId = (typeof HarnessId)[keyof typeof HarnessId];

/** Codex app-server enforces this text limit independently of the model token window. */
export const CODEX_INPUT_CHARACTERS = 1_048_576;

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
