import { CommandAccess, CommandArgumentType, CommandKind, CommandOrigin, CommandRequires, definePlugin, PluginCapability } from "@agent-harness/plugin-sdk";
import type { ICommandArgument, ICommandContext, ICommandEntry, ICommandOutcome } from "@agent-harness/plugin-sdk";
import { Service } from "@agent-harness/plugin-sdk";
import type { Context } from "@agent-harness/plugin-sdk";

import { MarketplaceAdmin } from "./Admin";
import { MarketplaceError, MarketplaceErrorCode, MarketplaceStore, Scope } from "./Store";
import type { FetchLike, IMarketplacePolicy } from "./Store";

declare module "@deepseek-ai/cordis" {
  interface Context {
    marketplace: MarketplaceService;
  }
}

export class MarketplaceService extends Service {
  constructor(
    ctx: Context,
    readonly store: MarketplaceStore,
    readonly admin: MarketplaceAdmin = new MarketplaceAdmin(store),
  ) {
    super(ctx, "marketplace");
  }
}

export interface IMarketplaceOptions {
  readonly stateDir: string;
  readonly project?: string;
  readonly policy?: IMarketplacePolicy;
  readonly fetch?: FetchLike;
}

const text = (name: string, description: string, required: boolean): ICommandArgument => ({ name, description, required, type: CommandArgumentType.String });

const scopeOf = (value: string | number | boolean | undefined): Scope | undefined => (value === Scope.User || value === Scope.Project || value === Scope.Local ? value : undefined);

function refusal(error: unknown): ICommandOutcome {
  if (error instanceof MarketplaceError) {
    return { ok: false, message: `${error.message} [${error.code}]` };
  }
  return { ok: false, message: error instanceof Error ? error.message : String(error) };
}

function shipped(contents: { skills: number; commands: number; scripts: readonly string[]; hooks: boolean; mcp: boolean; apps: boolean; agents: readonly { name: string; skills: readonly string[]; mcp: readonly string[] }[] }): string {
  const parts = [`${contents.skills} skill(s)`, `${contents.commands} command(s)`];
  if (contents.agents.length > 0) {
    parts.push(`${contents.agents.length} agent(s) (${contents.agents.map((agent) => `${agent.name}${agent.skills.length + agent.mcp.length === 0 ? "" : `: ${[...agent.skills, ...agent.mcp.map((server) => `MCP ${server}`)].join(", ")}`}`).join("; ")})`);
  }
  if (contents.scripts.length > 0) {
    parts.push(`${contents.scripts.length} script file(s) (${contents.scripts.slice(0, 5).join(", ")}${contents.scripts.length > 5 ? ", ..." : ""})`);
  }
  const unused = [contents.hooks ? "hooks" : "", contents.mcp ? "MCP servers" : "", contents.apps ? "apps" : ""].filter((one) => one !== "");
  return `${parts.join(", ")}${unused.length === 0 ? "" : `; also ships ${unused.join(", ")}, which this harness does not load`}`;
}

export default definePlugin<IMarketplaceOptions>({
  name: "marketplace",
  inject: ["commands"],
  capabilities: [PluginCapability.ContributeCommands],
  apply(ctx, options) {
    const store = new MarketplaceStore({ stateDir: options.stateDir, project: options.project ?? null, ...(options.policy === undefined ? {} : { policy: options.policy }), ...(options.fetch === undefined ? {} : { fetch: options.fetch }), onChange: () => ctx.emit("marketplace/changed") });
    new MarketplaceService(ctx, store);
    const effects = ["plugins.changed"];
    const done = (message: string): ICommandOutcome => ({ ok: true, message, effects });
    const add = (name: string, description: string, args: readonly ICommandArgument[], work: (values: Readonly<Record<string, string | number | boolean>>, context: ICommandContext) => ICommandOutcome | Promise<ICommandOutcome>, extra: Partial<ICommandEntry> = {}): void => {
      ctx.commands.register(
        name,
        {
          kind: CommandKind.Action,
          description,
          access: CommandAccess.Admin,
          requires: CommandRequires.Admin,
          origin: CommandOrigin.Plugin,
          arguments: args,
          name,
          handler: async (values, context) => {
            try {
              return await work(values, context);
            } catch (error) {
              return refusal(error);
            }
          },
          ...extra,
        },
        ctx,
      );
    };
    const spec = text("plugin", "plugin@marketplace", true);
    const scope = text("scope", "user, project or local (default user)", false);
    const readOnly: Partial<ICommandEntry> = { access: CommandAccess.Read, requires: CommandRequires.View };

    add("plugin:marketplace-add", "Add a marketplace: a folder, owner/repo on GitHub, or a git URL", [text("source", "A folder, owner/repo or a git URL", true)], async (values) => {
      const added = await store.addMarketplace(String(values["source"]));
      return done(`Added ${added.name}: ${added.plugins} plugin(s). /plugin:list shows them.`);
    });
    add("plugin:marketplace-list", "List the marketplaces", [], () => {
      const all = store.listMarketplaces();
      return { ok: true, message: all.length === 0 ? "No marketplace is added." : all.map((one) => `${one.name} (${one.kind}, ${one.plugins} plugin(s)): ${one.source}`).join("\n"), effects: [] };
    }, readOnly);
    add("plugin:marketplace-update", "Fetch a marketplace again", [text("name", "The marketplace", true)], async (values) => {
      const updated = await store.updateMarketplace(String(values["name"]));
      return done(`Updated ${updated.name}: ${updated.plugins} plugin(s).`);
    });
    add("plugin:marketplace-remove", "Remove a marketplace that has nothing installed", [text("name", "The marketplace", true)], (values) => {
      store.removeMarketplace(String(values["name"]));
      return done(`Removed ${String(values["name"])}.`);
    });
    add("plugin:list", "List the plugins marketplaces offer, and what is installed", [], () => {
      const listed = store.listPlugins();
      const lines = listed.map((one) => `${one.plugin}@${one.marketplace}${one.version === null ? "" : ` ${one.version}`}${one.installed.length === 0 ? "" : ` [installed: ${one.installed.join(", ")}]`}${one.description === "" ? "" : `: ${one.description}`}`);
      return { ok: true, message: lines.length === 0 ? "No plugin is listed. /plugin:marketplace-add adds a marketplace." : lines.join("\n"), effects: [] };
    }, readOnly);
    add("plugin:inspect", "Show what a plugin would install: its source, commit and contents", [spec], async (values) => {
      const found = await store.inspect(String(values["plugin"]));
      return { ok: true, message: `${found.spec} ${found.version} from ${found.source}${found.commit === null ? "" : ` at ${found.commit}`}: ${shipped(found.contents)}`, effects: [] };
    }, readOnly);
    add("plugin:install", "Install a plugin (it brings skills and commands, and any scripts they run: only install what you trust)", [spec, scope], async (values) => {
      const result = await store.install(String(values["plugin"]), { trusted: true, ...(scopeOf(values["scope"]) === undefined ? {} : { scope: scopeOf(values["scope"])! }) });
      return done(`${result.changed ? "Installed" : "Already installed:"} ${result.spec} ${result.version} (${result.scope}): ${shipped(result.contents)}`);
    }, { confirm: true });
    add("plugin:update", "Fetch an installed plugin again (it may bring new code: only update what you trust)", [spec, scope], async (values) => {
      const result = await store.update(String(values["plugin"]), { trusted: true, ...(scopeOf(values["scope"]) === undefined ? {} : { scope: scopeOf(values["scope"])! }) });
      return done(`${result.changed ? "Updated to" : "Already at"} ${result.version}: ${result.spec} (${result.scope}).`);
    }, { confirm: true });
    add("plugin:uninstall", "Uninstall a plugin", [spec, scope], (values) => {
      store.uninstall(String(values["plugin"]), scopeOf(values["scope"]));
      return done(`Uninstalled ${String(values["plugin"])}.`);
    });
    add("plugin:enable", "Turn an installed plugin on", [spec, scope], (values) => {
      store.setEnabled(String(values["plugin"]), true, scopeOf(values["scope"]));
      return done(`Enabled ${String(values["plugin"])}.`);
    });
    add("plugin:disable", "Turn an installed plugin off", [spec, scope], (values) => {
      store.setEnabled(String(values["plugin"]), false, scopeOf(values["scope"]));
      return done(`Disabled ${String(values["plugin"])}.`);
    });
  },
});

export { MarketplaceErrorCode };
