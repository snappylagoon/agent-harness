/**
 * The vocabularies of the subscription harnesses on the wire. The contract is browser-safe and imports no other package, so the values
 * are spelled here and `tests/protocol/Harnesses.test.ts` keeps them equal to the core's tables (`core/src/Harnesses.ts`).
 */

export const HARNESS_IDS = ["claude_code", "codex", "grok", "antigravity"] as const;
/** What a probe can find out about one harness. `unprobed` is not a wire value: a first call probes before it answers. */
export const HARNESS_AVAILABILITIES = ["missing", "outdated", "signed_out", "ready", "unsupported_version"] as const;
/** Where a harness's model list came from: fixed descriptors, ACP or Codex app-server discovery. */
export const HARNESS_MODEL_SOURCES = ["descriptor", "acp", "app_server"] as const;
