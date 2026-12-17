/**
 * The per-vendor quirks of an ACP agent (Grok here, Antigravity in AntigravityDialect.ts): how to start it, what to say in `initialize`, which `authenticate`
 * method to use, which environment to give it, and a version gate.
 *
 * ACP facts checked against agentclientprotocol.com on 2026-12-17 (see `@agent-harness/acp` Methods.ts):
 *  - `authenticate` is a real agent method (params `{ methodId }`); the ids come from `authMethods` in the
 *    `initialize` result. `session/cancel` is a NOTIFICATION. `session/load` needs `agentCapabilities.loadSession`.
 *  - fs/* and terminal/* are CLIENT methods the agent calls. agha v1 advertises NEITHER capability, so a
 *    conforming agent does not call them; the client still answers "method not found" if one does.
 *  - UNCONFIRMED (no vendor login here, docs.grok.com/build/cli answered 404 when fetched): that Grok's
 *    `grok agent stdio` advertises an auth method with id `cached_token`, and that it asks permission with
 *    `session/request_permission`. The plan names both; a live check with the real `grok` settles them.
 *    The client picks `cached_token` only when the agent lists it in `authMethods` (or lists none).
 *
 * Antigravity facts and UNCONFIRMED items are in AntigravityDialect.ts.
 *
 * Safety: the child environment is an allowlist (`cliEnvironment`), never the ambient one. `ANTHROPIC_API_KEY`
 * and `OPENAI_API_KEY` are never copied. `XAI_API_KEY` is set only from a secret value the caller resolved and
 * passes in; this module never reads it from `process.env`, never puts it in argv and never logs it.
 */
import { ACP_PROTOCOL_VERSION, type AcpInitializeParams, type AcpInitializeResult } from "@agent-harness/acp";
import { HarnessId } from "@agent-harness/core";
import { RUNTIME, cliEnvironment } from "@agent-harness/agent/harness/cli/Environment";
import { descriptorOf } from "../availability/Descriptors";

/** Environment variable names this folder sets or refuses. One home for the literals. */
export const AcpEnvName = {
  XaiApiKey: "XAI_API_KEY",
  AnthropicApiKey: "ANTHROPIC_API_KEY",
  OpenAiApiKey: "OPENAI_API_KEY",
} as const;

/** The authenticate method ids a dialect may choose. */
export const AcpAuthMethodId = {
  /** Grok: use the token the person's own `grok login` cached. UNCONFIRMED until the live gate. */
  CachedToken: "cached_token",
} as const;

/** Variables a Windows or POSIX CLI needs beyond the runtime list to find the person's own login cache. */
const LOGIN_CACHE_ENV: readonly string[] = ["APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH", "XDG_CONFIG_HOME", "XDG_DATA_HOME"];

export interface AcpDialect {
  readonly harness: HarnessId;
  readonly displayName: string;
  /** The executable name (from the descriptor row). */
  readonly executable: string;
  /** The arguments after the executable that start the ACP server on stdio. */
  readonly argv: readonly string[];
  /** The `authenticate` method this vendor uses with the person's own login; `null`: do not authenticate. */
  readonly authenticateMethodId: string | null;
  /** The env var that carries an API key on the API-key route; `null`: the vendor has none. */
  readonly apiKeyEnv: string | null;
  initializeParams(): AcpInitializeParams;
  /** The child environment. `apiKey` is a resolved secret value, or absent for the person's own login. */
  env(source: Readonly<Record<string, string | undefined>>, apiKey?: string | null): Record<string, string>;
  /** A reason to refuse this agent after `initialize` (an unsupported version), or `null`. */
  versionGate(initialized: AcpInitializeResult): string | null;
}

/** The shared allowlisted env: what a process needs, plus the key only when a resolved value is passed. */
export function acpChildEnvironment(
  source: Readonly<Record<string, string | undefined>>,
  apiKeyName: string | null,
  apiKey: string | null | undefined,
): Record<string, string> {
  const env = cliEnvironment(null, { names: [...RUNTIME, ...LOGIN_CACHE_ENV], source });
  if (apiKeyName !== null && apiKey !== undefined && apiKey !== null && apiKey !== "") {
    env[apiKeyName] = apiKey;
  }
  return env;
}

/** `initialize` for agha v1: protocol 1, and no client file system or terminal capability. */
export function agentInitializeParams(): AcpInitializeParams {
  return {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "agha", version: "0.1.0" },
  };
}

const grokRow = descriptorOf(HarnessId.Grok);

export const GROK_DIALECT: AcpDialect = {
  harness: HarnessId.Grok,
  displayName: grokRow.displayName,
  executable: grokRow.executable,
  argv: ["agent", "stdio"],
  authenticateMethodId: AcpAuthMethodId.CachedToken,
  apiKeyEnv: AcpEnvName.XaiApiKey,
  initializeParams: agentInitializeParams,
  env: (source, apiKey) => acpChildEnvironment(source, AcpEnvName.XaiApiKey, apiKey),
  versionGate: () => null,
};
