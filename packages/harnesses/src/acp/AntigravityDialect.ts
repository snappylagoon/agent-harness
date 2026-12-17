/**
 * The Antigravity dialect: `agy acp` over the shared ACP client.
 *
 * Checked 2026-12-17 against antigravity.google/docs/cli/acp:
 *  - `agy acp [flags]` is how an editor starts the agent: JSON-RPC on stdin and stdout. `agy acp --help` shows
 *    whether the installed version has ACP.
 *  - Sign-in is the person's own: an interactive `agy` session, or `agy acp --login` (personal Google account).
 *    `agy acp` reuses the cached credentials. So there is no API-key route (`apiKeyEnv: null`).
 *
 * UNCONFIRMED (the page does not cover them; the IDE ACP guide answered 404; no vendor login here): the
 * `authMethods` ids `agy` advertises, how it asks permission (`session/request_permission` is the ACP standard),
 * `loadSession` support, what `--gemini-dir` does exactly, and any version quirk. Until a live check settles the
 * sign-in id, `authenticateMethodId` is `null`: the client does not call `authenticate` and relies on the cache.
 * `--gemini-dir <path>` is an OPTIONAL option, OFF by default; when set it adds the path to argv (a path, never a secret).
 *
 * The env is an allowlist (`acpChildEnvironment`): ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY and
 * GOOGLE_API_KEY are never copied.
 */
import { HarnessId } from "@agent-harness/core";
import { compareVersions } from "../availability/Versions";
import { descriptorOf } from "../availability/Descriptors";
import { acpChildEnvironment, agentInitializeParams, type AcpDialect } from "./Dialect";

const row = descriptorOf(HarnessId.Antigravity);

/** The argv after `agy`: `acp`, plus `--gemini-dir <path>` only when a directory is configured. */
export function antigravityArgv(geminiDir?: string | null): readonly string[] {
  return geminiDir === undefined || geminiDir === null || geminiDir === "" ? ["acp"] : ["acp", "--gemini-dir", geminiDir];
}

/** One known difference between `agy` versions. Empty ranges are placeholders until a live check records real ones. */
export interface AntigravityVersionGate {
  /** Inclusive lower bound; `null`: no lower bound. */
  readonly from: string | null;
  /** Exclusive upper bound; `null`: no upper bound. */
  readonly before: string | null;
  readonly differs: string;
  readonly reason: string;
}

/** Quirk gates keyed by version range. No quirk is confirmed yet (UNCONFIRMED): the table starts empty. */
export const ANTIGRAVITY_VERSION_GATES: readonly AntigravityVersionGate[] = [];

/** The refusal for a version below the descriptor minimum, or `null` (also when the version is absent or unparsable). */
export function antigravityVersionGate(version: string | undefined | null): string | null {
  if (version === undefined || version === null) return null;
  const order = compareVersions(version, row.minimumVersion);
  if (order === null || order >= 0) return null;
  return `${row.displayName} ${version} is older than the supported ${row.minimumVersion}: update the ${row.executable} CLI`;
}

export const ANTIGRAVITY_DIALECT: AcpDialect = {
  harness: HarnessId.Antigravity,
  displayName: row.displayName,
  executable: row.executable,
  argv: antigravityArgv(),
  authenticateMethodId: null,
  apiKeyEnv: null,
  initializeParams: agentInitializeParams,
  env: (source) => acpChildEnvironment(source, null, null),
  versionGate: (initialized) => antigravityVersionGate(initialized.agentInfo?.version),
};

/** The dialect with an optional `--gemini-dir`; none: `ANTIGRAVITY_DIALECT`. */
export function antigravityDialect(geminiDir?: string | null): AcpDialect {
  return { ...ANTIGRAVITY_DIALECT, argv: antigravityArgv(geminiDir) };
}
