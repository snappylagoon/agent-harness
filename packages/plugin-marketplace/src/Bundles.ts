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
    /** A bundle loaded with something left out or not acted on: a file that did not load, an agent file that is refused, `hooks` or `apps` it ships (named). */
    "bundles/warned"(warning: IBundleWarning): void;
    /** A bundle folder that cannot be read as a bundle (named); the others still load. */
    "bundles/refused"(refusal: IBundleWarning): void;
    /** What is installed or enabled changed (the marketplace emits it; the bundles plugin reads again). */
    "marketplace/changed"(): void;
  }
}

export interface IBundlesOptions {
  /** A bundle folder, or a folder of bundle folders. */
  readonly directory?: string;
  readonly directories?: readonly string[];
  /** The marketplace's state folder: the enabled installs there are loaded too. */
  readonly stateDir?: string;
  /** The project whose `project` and `local` scope installs are read. */
  readonly project?: string;
  /** As the `skills-directory` option: lets the skills of these bundles run `!`command``. */
  readonly dynamicContext?: IDynamicContext;
}

/**
 * Plugin `bundles-directory` (docs/MARKETPLACE.md): loads plugin bundles from its folders and, with `stateDir`, from what the marketplace installed and
 * enabled. Each skill is registered as `bundle:skill` (and the command `/bundle:skill`), each command file as `/bundle:command`, each agent as `bundle:agent` in the `agents` registry. A bundle that cannot be read
 * is refused by name (`bundles/refused`) and the others load; what a bundle ships that is not loaded (`hooks`, `apps`, an agent file that is refused) is named in `bundles/warned`.
 * It reads again when the marketplace says something changed (`marketplace/changed`) and, while the kernel watches, when a folder changes.
 */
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
            // off until a person connects it: a command from a bundle is code that starts when it is turned on
            const spec = bundleServerSpec(bundle.manifest.name, serverName, raw, folder);
            mcp.declareExternal(spec);
            declared.push(spec.id);
          } catch (error) {
            say("bundles/warned", { path: folder, message: `${folder}: MCP server ${serverName} not declared: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
        // an agent of a bundle is `<bundle>:<slug>`, read-only, in the `agents` registry (docs/AGENTS.md): it goes with the bundle when it is uninstalled or turned off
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
    // the servers of bundles go when the bundles plugin does (or reads again): they are declared afresh from the folders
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
