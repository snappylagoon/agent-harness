/** The four subscription harnesses, spelled once (wire strings: snake_case). `harnesses/availability/Descriptors.ts` says what each is. */
export const HarnessId = {
  ClaudeCode: "claude_code",
  Codex: "codex",
  Grok: "grok",
  Antigravity: "antigravity",
} as const;
export type HarnessId = (typeof HarnessId)[keyof typeof HarnessId];

/** Every harness id, in the order a list shows them. */
export const HARNESS_IDS = [HarnessId.ClaudeCode, HarnessId.Codex, HarnessId.Grok, HarnessId.Antigravity] as const;

/** What a probe can find out about one harness (docs/HARNESSES.md, "Availability and probe"). */
export const HarnessAvailability = {
  Missing: "missing",
  Outdated: "outdated",
  SignedOut: "signed_out",
  Ready: "ready",
  UnsupportedVersion: "unsupported_version",
} as const;
export type HarnessAvailability = (typeof HarnessAvailability)[keyof typeof HarnessAvailability];

/** Every availability state, in the order a schema lists them. */
export const HARNESS_AVAILABILITIES = [
  HarnessAvailability.Missing,
  HarnessAvailability.Outdated,
  HarnessAvailability.SignedOut,
  HarnessAvailability.Ready,
  HarnessAvailability.UnsupportedVersion,
] as const;
