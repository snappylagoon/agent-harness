import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { HostedTool, AiToolUnion, AiToolFiles } from "@agent-harness/agent";
import { setDefaultRunningDelegates, setMaxModelStreams } from "@agent-harness/agent/Authoring";
import { bindingFor, defaultProviders, DESCRIBERS } from "@agent-harness/core/BindingComposition";
import { configureSharedModules } from "@agent-harness/kernel";
import { configureAgentBindings } from "@agent-harness/plugin-agent";
import { configureDataBindings, dataOf } from "@agent-harness/plugin-data";
import { configureMcpBindings } from "@agent-harness/plugin-mcp";
import { constantTimeEqual, parseApiToken, refusal } from "@agent-harness/plugin-auth";
import { defaultExtractors } from "@agent-harness/plugin-extractors";
import { modelAddress, modelEntry } from "@agent-harness/plugin-models/Entry";
import { locateModelFiles, readFiles } from "@agent-harness/plugin-models/Files";
import { configureProviderBindings } from "@agent-harness/plugin-providers";
import { configureSeamBindings } from "@agent-harness/plugin-seams";
import { envOnlyStore, liveRedactor, liveSecrets, secretRef } from "@agent-harness/plugin-secrets";
import { configureHostLimits, configurePluginDataAccess, configureWave8Host } from "@agent-harness/plugin-sdk";
import { configureScriptToolsBindings } from "@agent-harness/plugin-script-tools";
import { configureToolBindings } from "@agent-harness/plugin-tools";
import { dataBindings, toolBindings } from "./WaveFiveBindings";
import { agentBindings, mcpBindings, scriptToolsBindings } from "./WaveSixBindings";

const hostBindingModule = (packageName: string): (() => string | undefined) => () => {
  let root: string;
  try {
    root = Bun.resolveSync(packageName, import.meta.dir);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ERR_MODULE_NOT_FOUND") {
      return undefined;
    }
    throw error;
  }
  const source = join(dirname(root), "HostBindings.ts");
  return existsSync(source) ? source : undefined;
};

configureSharedModules([
  hostBindingModule("@agent-harness/plugin-providers"),
  hostBindingModule("@agent-harness/plugin-seams"),
  hostBindingModule("@agent-harness/plugin-data"),
  hostBindingModule("@agent-harness/plugin-tools"),
  hostBindingModule("@agent-harness/plugin-agent"),
  hostBindingModule("@agent-harness/plugin-mcp"),
  hostBindingModule("@agent-harness/plugin-script-tools"),
]);
configureHostLimits({ setDefaultRunningDelegates, setMaxModelStreams });
configureWave8Host({ HostedTool, AiToolUnion, AiToolFiles });
configureProviderBindings({
  constantTimeEqual, parseApiToken, refusal, modelAddress, modelEntry,
  locateModelFiles, readFiles, bindingFor, defaultProviders, DESCRIBERS,
});
configureSeamBindings({ defaultExtractors, envOnlyStore, liveSecrets, liveRedactor, secretRef });
configureDataBindings(dataBindings);
configurePluginDataAccess(dataOf);
configureToolBindings(toolBindings);
configureAgentBindings(agentBindings);
configureMcpBindings(mcpBindings);
configureScriptToolsBindings(scriptToolsBindings);
