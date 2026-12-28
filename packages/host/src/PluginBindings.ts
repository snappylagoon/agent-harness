import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HostedTool, AiToolUnion, AiToolFiles } from "@agent-harness/agent";
import { setDefaultRunningDelegates, setMaxModelStreams } from "@agent-harness/agent/Authoring";
import { bindingFor, defaultProviders, DESCRIBERS } from "@agent-harness/core/BindingComposition";
import { configureSharedModules } from "@agent-harness/kernel";
import { configureAgentBindings } from "@agent-harness/plugin-agent";
import { configureUiBindings } from "@agent-harness/plugin-ui";
import { configureMarketplaceBindings } from "@agent-harness/plugin-marketplace";
import { configureCouncilBindings } from "@agent-harness/plugin-council";
import { configureTaskBoardBindings } from "@agent-harness/plugin-task-board";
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
import { uiBindings, marketplaceBindings, councilBindings, taskBoardBindings } from "./WaveNineBindings";

const hostSourceModule = (packageName: string, file: string): (() => string | undefined) => () => {
  let root: string;
  try {
    root = fileURLToPath(import.meta.resolve(packageName));
  } catch (error) {
    if ((error as { code?: unknown }).code === "ERR_MODULE_NOT_FOUND") {
      return undefined;
    }
    throw error;
  }
  const source = join(dirname(root), file);
  return existsSync(source) ? source : undefined;
};

const hostBindingModule = (packageName: string): (() => string | undefined) => hostSourceModule(packageName, "HostBindings.ts");

configureSharedModules([
  hostBindingModule("@agent-harness/plugin-providers"),
  hostBindingModule("@agent-harness/plugin-seams"),
  hostBindingModule("@agent-harness/plugin-data"),
  hostBindingModule("@agent-harness/plugin-tools"),
  hostBindingModule("@agent-harness/plugin-agent"),
  hostBindingModule("@agent-harness/plugin-mcp"),
  hostBindingModule("@agent-harness/plugin-script-tools"),
  hostBindingModule("@agent-harness/plugin-ui"),
  hostBindingModule("@agent-harness/plugin-marketplace"),
  hostBindingModule("@agent-harness/plugin-council"),
  hostSourceModule("@agent-harness/plugin-council", "UiBindings.ts"),
  hostBindingModule("@agent-harness/plugin-task-board"),
]);
configureHostLimits({ setDefaultRunningDelegates, setMaxModelStreams });
configureWave8Host({ HostedTool, AiToolUnion, AiToolFiles });
const providerBindings = {
  constantTimeEqual, parseApiToken, refusal, modelAddress, modelEntry,
  locateModelFiles, readFiles, bindingFor, defaultProviders, DESCRIBERS,
};
const seamBindings = { defaultExtractors, envOnlyStore, liveSecrets, liveRedactor, secretRef };
const hostBindings = {
  configureProviderBindings: providerBindings,
  configureSeamBindings: seamBindings,
  configureDataBindings: dataBindings,
  configureToolBindings: toolBindings,
  configureAgentBindings: agentBindings,
  configureMcpBindings: mcpBindings,
  configureScriptToolsBindings: scriptToolsBindings,
  configureUiBindings: uiBindings,
  configureMarketplaceBindings: marketplaceBindings,
  configureCouncilBindings: councilBindings,
  configureTaskBoardBindings: taskBoardBindings,
} as const;

configureProviderBindings(providerBindings);
configureSeamBindings(seamBindings);
configureDataBindings(dataBindings);
configurePluginDataAccess(dataOf);
configureToolBindings(toolBindings);
configureAgentBindings(agentBindings);
configureMcpBindings(mcpBindings);
configureScriptToolsBindings(scriptToolsBindings);
configureUiBindings(uiBindings);
configureMarketplaceBindings(marketplaceBindings);
configureCouncilBindings(councilBindings);
configureTaskBoardBindings(taskBoardBindings);

export type HostReleaseOptions = { readonly hostReleases: readonly string[] };

type ReleaseBinding = { readonly root: string; readonly file: string; readonly names: readonly string[] };

function hostPathKey(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(hostPathKey(root), hostPathKey(candidate));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function configureExportsOf(text: string): readonly string[] {
  const scanned = new Bun.Transpiler({ loader: "js" }).scan(text);
  return scanned.exports.filter((name) => Object.hasOwn(hostBindings, name));
}

function bindingFileOf(root: string): ReleaseBinding | undefined {
  const explicit = join(root, "HostBindings.js");
  const candidate = existsSync(explicit) ? explicit : join(root, "index.js");
  if (!existsSync(candidate)) {
    return undefined;
  }
  const real = realpathSync(candidate);
  if (!inside(root, real)) {
    throw new TypeError(`host release binding file escapes its release folder: ${candidate}`);
  }
  if (!statSync(real).isFile()) {
    throw new TypeError(`host release binding path is not a file: ${candidate}`);
  }
  const names = configureExportsOf(readFileSync(real, "utf8"));
  return names.length === 0 ? undefined : { root, file: real, names };
}

/**
 * Initializes explicit official host-supplied packaged releases from their actual
 * loaded modules: configure each release's released binding module (HostBindings.js,
 * or its root index.js when that is the explicit binding module) with this host's
 * binding values, and return the exact release folders for bootHarness to trust and
 * share. Never called by id, path suffix or manifest: only the folders the host names.
 */
export async function configureHostReleases(roots: readonly string[]): Promise<HostReleaseOptions> {
  const releases: string[] = [];
  for (const root of roots) {
    if (typeof root !== "string" || root.trim() === "") {
      throw new TypeError("host release roots must be non-empty release folder paths");
    }
    const resolved = resolve(root);
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new TypeError(`host release "${root}" is not a release folder`);
    }
    releases.push(realpathSync(resolved));
  }
  const bindings = releases.flatMap((root) => {
    const binding = bindingFileOf(root);
    return binding === undefined ? [] : [binding];
  });
  for (const binding of bindings) {
    const loaded = await import(pathToFileURL(binding.file).href) as Readonly<Record<string, unknown>>;
    for (const name of binding.names) {
      const configure = loaded[name];
      if (typeof configure !== "function") {
        throw new TypeError(`host release binding "${name}" is not a function in ${binding.file}`);
      }
      (configure as (bindings: unknown) => void)(hostBindings[name as keyof typeof hostBindings]);
    }
  }
  return { hostReleases: releases };
}
