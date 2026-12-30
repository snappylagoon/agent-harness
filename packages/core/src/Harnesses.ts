import { HARNESS_NAME } from "./Identity";

export const HarnessId = {
  ClaudeCode: "claude_code",
  Codex: "codex",
  Grok: "grok",
  Antigravity: "antigravity",
  OpenCode: "opencode",
} as const;
export type HarnessId = (typeof HarnessId)[keyof typeof HarnessId];

/** The CLI harness that has no Settings row. */
export const PI_HARNESS_ID = "pi";

/** How a harness takes a message while it works: into the running turn, by cancelling and prompting again, or not before the next turn. */
export const SteerMode = { Inject: "inject", Restart: "restart", NextTurn: "next_turn" } as const;
export type SteerMode = (typeof SteerMode)[keyof typeof SteerMode];

/** Every harness declares its mode here: a new `HarnessId` does not compile without one. */
export const HARNESS_STEER_MODES: Readonly<Record<HarnessId | typeof HARNESS_NAME | typeof PI_HARNESS_ID, SteerMode>> = {
  [HARNESS_NAME]: SteerMode.Inject,
  [HarnessId.ClaudeCode]: SteerMode.Inject,
  [HarnessId.Codex]: SteerMode.Inject,
  [HarnessId.Grok]: SteerMode.Restart,
  [HarnessId.Antigravity]: SteerMode.Restart,
  [HarnessId.OpenCode]: SteerMode.Restart,
  [PI_HARNESS_ID]: SteerMode.NextTurn,
};

/** Codex app-server enforces this text limit independently of the model token window. */
export const CODEX_INPUT_CHARACTERS = 1_048_576;

export const HARNESS_IDS = [HarnessId.ClaudeCode, HarnessId.Codex, HarnessId.Grok, HarnessId.Antigravity, HarnessId.OpenCode] as const;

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
