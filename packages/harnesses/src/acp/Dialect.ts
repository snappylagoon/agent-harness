import { ACP_PROTOCOL_VERSION, type AcpInitializeParams, type AcpInitializeResult } from "@agent-harness/acp";
import { HarnessId } from "@agent-harness/core/Authoring";
import { RUNTIME, cliEnvironment } from "@agent-harness/agent/Authoring";
import { descriptorOf } from "../availability/Descriptors";

export const AcpEnvName = {
  XaiApiKey: "XAI_API_KEY",
  AnthropicApiKey: "ANTHROPIC_API_KEY",
  OpenAiApiKey: "OPENAI_API_KEY",
} as const;

export const AcpAuthMethodId = {
  CachedToken: "cached_token",
} as const;

const LOGIN_CACHE_ENV: readonly string[] = ["APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH", "XDG_CONFIG_HOME", "XDG_DATA_HOME"];

export interface AcpDialect {
  readonly harness: HarnessId;
  readonly displayName: string;
  readonly executable: string;
  readonly argv: readonly string[];
  readonly authenticateMethodId: string | null;
  readonly apiKeyEnv: string | null;
  initializeParams(): AcpInitializeParams;
  env(source: Readonly<Record<string, string | undefined>>, apiKey?: string | null): Record<string, string>;
  versionGate(initialized: AcpInitializeResult): string | null;
}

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
