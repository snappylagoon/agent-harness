import { AgentScope } from "@agent-harness/core";
import { definePlugin, watchFiles, PluginCapability } from "@agent-harness/kernel";
import { agentEntryOf } from "@agent-harness/plugin-agents";
import { bundleServerSpec } from "@agent-harness/plugin-mcp";
import { registerSkill, skillShell } from "@agent-harness/plugin-skills";
import type { IDynamicContext } from "@agent-harness/plugin-skills";
import { existsSync, statSync } from "node:fs";

import { BundleRefused, bundleFolders, readBundle } from "./Bundle";
import type { IBundleWarning } from "./Bundle";
import { importedBundleFolders } from "./Imports";
import { enabledBundleFolders } from "./Store";

declare module "@deepseek-ai/cordis" {
  interface Events {
    "bundles/warned"(warning: IBundleWarning): void;
    "bundles/refused"(refusal: IBundleWarning): void;
    "marketplace/changed"(): void;
  }
}

export interface IBundlesOptions {
  readonly directory?: string;
  readonly directories?: readonly string[];
  readonly stateDir?: string;
  readonly project?: string;
  readonly dynamicContext?: IDynamicContext;
}

export default definePlugin<IBundlesOptions>({
  name: "bundles-directory",
  inject: ["skills", "commands", "agents"],
  capabilities: [PluginCapability.ContributeSkills, PluginCapability.ContributeCommands, PluginCapability.ContributeAgents],
  apply(ctx, options) {
    const configured = [...(options.directory === undefined ? [] : [options.directory]), ...(options.directories ?? [])];
    for (const directory of configured) {
      if (!existsSync(directory) || !statSync(directory).isDirectory()) {
        throw new Error(`bundles directory "${directory}" does not exist`);
      }
    }
    const shell = options.dynamicContext === undefined ? undefined : skillShell(options.dynamicContext);
    const folders = [...configured.flatMap((directory) => bundleFolders(directory)), ...(options.stateDir === undefined ? [] : [...enabledBundleFolders(options.stateDir, options.project ?? null), ...importedBundleFolders(options.stateDir)])];
    const names = new Map<string, string>();
    const declared: string[] = [];
    const say = (event: "bundles/warned" | "bundles/refused", one: IBundleWarning): void => {
      console.warn(`bundle ${event === "bundles/warned" ? "warning" : "refused"}: ${one.message}`);
      ctx.emit(event, one);
    };
    for (const folder of folders) {
      try {
        const bundle = readBundle(folder);
        const first = names.get(bundle.manifest.name);
        if (first !== undefined) {
          say("bundles/warned", { path: folder, message: `${folder}: a bundle named ${bundle.manifest.name} is already loaded from ${first}; this one is left out` });
          continue;
        }
        names.set(bundle.manifest.name, folder);
        for (const warning of bundle.warnings) {
          say("bundles/warned", warning);
        }
        for (const skill of bundle.skills) {
          try {
            registerSkill(ctx, skill, `${bundle.manifest.name}:${skill.name}`, shell);
          } catch (error) {
            say("bundles/warned", { path: skill.directory, message: `${skill.directory}: not registered: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
        for (const [serverName, raw] of Object.entries(bundle.mcpServers)) {
          const mcp = ctx.get("mcp");
          if (mcp === undefined) {
            say("bundles/warned", { path: folder, message: `${folder}: ships the MCP server ${serverName}: mount the mcp-servers plugin (before this one) to use it` });
            continue;
          }
          try {
            const spec = bundleServerSpec(bundle.manifest.name, serverName, raw, folder);
            mcp.declareExternal(spec);
            declared.push(spec.id);
          } catch (error) {
            say("bundles/warned", { path: folder, message: `${folder}: MCP server ${serverName} not declared: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
        for (const agent of bundle.agents) {
          try {
            ctx.agents.register(agent.id, agentEntryOf(agent.parsed, AgentScope.Bundle, agent.path, bundle.manifest.name), ctx);
          } catch (error) {
            say("bundles/warned", { path: agent.path, message: `${agent.path}: agent not registered: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
        for (const command of bundle.commands) {
          try {
            ctx.commands.register(command.name, { ...command.entry, name: command.name }, ctx);
          } catch (error) {
            say("bundles/warned", { path: command.entry.file ?? folder, message: `${command.entry.file ?? folder}: not registered: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
      } catch (error) {
        say("bundles/refused", { path: error instanceof BundleRefused ? error.path : folder, message: error instanceof Error ? error.message : String(error) });
      }
    }
    ctx.effect(() => () => {
      for (const id of declared) {
        void ctx.get("mcp")?.servers.remove(id).catch(() => undefined);
      }
    });
    ctx.on("marketplace/changed", () => {
      void ctx.fiber.restart();
    });
    watchFiles(ctx, configured, () => {
      void ctx.fiber.restart();
    });
  },
});
