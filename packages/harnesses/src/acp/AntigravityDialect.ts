import { HarnessId } from "@agent-harness/core/Authoring";
import { compareVersions } from "../availability/Versions";
import { descriptorOf } from "../availability/Descriptors";
import { acpChildEnvironment, agentInitializeParams, type AcpDialect } from "./Dialect";

const row = descriptorOf(HarnessId.Antigravity);

export function antigravityArgv(geminiDir?: string | null): readonly string[] {
  return geminiDir === undefined || geminiDir === null || geminiDir === "" ? ["acp"] : ["acp", "--gemini-dir", geminiDir];
}

export interface AntigravityVersionGate {
  readonly from: string | null;
  readonly before: string | null;
  readonly differs: string;
  readonly reason: string;
}

export const ANTIGRAVITY_VERSION_GATES: readonly AntigravityVersionGate[] = [];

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

export function antigravityDialect(geminiDir?: string | null): AcpDialect {
  return { ...ANTIGRAVITY_DIALECT, argv: antigravityArgv(geminiDir) };
}
