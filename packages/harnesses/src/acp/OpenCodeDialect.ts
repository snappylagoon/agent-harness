import { HarnessId } from "@agent-harness/core/Authoring";
import { descriptorOf } from "../availability/Descriptors";
import { compareVersions } from "../availability/Versions";
import { acpChildEnvironment, agentInitializeParams, type AcpDialect } from "./Dialect";

const row = descriptorOf(HarnessId.OpenCode);

export const OPENCODE_DIALECT: AcpDialect = {
  harness: HarnessId.OpenCode,
  displayName: row.displayName,
  executable: row.executable,
  argv: ["acp", "--pure"],
  authenticateMethodId: null,
  apiKeyEnv: null,
  initializeParams: agentInitializeParams,
  env: source => acpChildEnvironment(source, null, null),
  versionGate: initialized => {
    const version = initialized.agentInfo?.version;
    const order = version === undefined ? null : compareVersions(version, row.minimumVersion);
    return order === null || order < 0
      ? `OpenCode must report version ${row.minimumVersion} or newer in ACP initialize (received '${version ?? "unknown"}')`
      : null;
  },
};
