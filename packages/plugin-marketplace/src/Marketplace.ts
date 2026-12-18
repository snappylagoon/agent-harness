import { CommandAccess, CommandArgumentType, CommandKind, CommandOrigin, CommandRequires, definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { ICommandArgument, ICommandContext, ICommandEntry, ICommandOutcome } from "@agent-harness/kernel";
import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import { MarketplaceAdmin } from "./Admin";
import { MarketplaceError, MarketplaceErrorCode, MarketplaceStore, Scope } from "./Store";
import type { FetchLike, IMarketplacePolicy } from "./Store";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The marketplace: catalogues, install state (docs/MARKETPLACE.md). The `/plugin:*` commands drive it. */
    marketplace: MarketplaceService;
  }
}

export class MarketplaceService extends Service {
  constructor(
    ctx: Context,
    readonly store: MarketplaceStore,
    /** What the app's Skills tab does (the `marketplace.*` methods): the store and the skill imports, with structured answers. */
    readonly admin: MarketplaceAdmin = new MarketplaceAdmin(store),
  ) {
    super(ctx, "marketplace");
  }
}

export interface IMarketplaceOptions {
  /** Where the marketplaces, the cache and the user-scope install state live. */
  readonly stateDir: string;
  /** The project whose `project` and `local` scopes the commands may write; left out, only `user`. */
  readonly project?: string;
  /** What this deployment allows (managed policy): see `IMarketplacePolicy`. */
  readonly policy?: IMarketplacePolicy;
  /** The network seam of the engine installer (default: the global `fetch`). */
  readonly fetch?: FetchLike;
}

const text = (name: string, description: string, required: boolean): ICommandArgument => ({ name, description, required, type: CommandArgumentType.String });

const scopeOf = (value: string | number | boolean | undefined): Scope | undefined => (value === Scope.User || value === Scope.Project || value === Scope.Local ? value : undefined);

/** A refusal as a person reads it: the message, and for `needs_trust` what the bundle ships. */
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

/**
 * Plugin `marketplace` (docs/MARKETPLACE.md): the `marketplace` service and the commands that drive it, `/plugin:marketplace-add`, `/plugin:marketplace-list`,
 * `/plugin:marketplace-update`, `/plugin:marketplace-remove`, `/plugin:list`, `/plugin:inspect`, `/plugin:install`, `/plugin:update`, `/plugin:uninstall`, `/plugin:enable`
 * and `/plugin:disable`. Anything that changes what is installed needs the right to administer the session, and the two that bring code in
 * (`install`, `update`) ask the person to confirm first (`/plugin:inspect` tells them what they would be trusting). Pair it with `bundles-directory` (same `stateDir`).
 */
export default definePlugin<IMarketplaceOptions>({
  name: "marketplace",
  inject: ["commands"],
  capabilities: [PluginCapability.ContributeCommands],
  apply(ctx, options) {
    const store = new MarketplaceStore({ stateDir: options.stateDir, project: options.project ?? null, ...(options.policy === undefined ? {} : { policy: options.policy }), ...(options.fetch === undefined ? {} : { fetch: options.fetch }), onChange: () => ctx.emit("marketplace/changed") });
    new MarketplaceService(ctx, store);
    const effects = ["plugins.changed"];
    const done = (message: string): ICommandOutcome => ({ ok: true, message, effects });
    const add = (name: string, description: string, args: readonly ICommandArgument[], work: (values: Readonly<Record<string, string | number | boolean>>, context: ICommandContext) => ICommandOutcome, extra: Partial<ICommandEntry> = {}): void => {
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
          handler: (values, context) => {
            try {
              return work(values, context);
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

    add("plugin:marketplace-add", "Add a marketplace: a folder, owner/repo on GitHub, or a git URL", [text("source", "A folder, owner/repo or a git URL", true)], (values) => {
      const added = store.addMarketplace(String(values["source"]));
      return done(`Added ${added.name}: ${added.plugins} plugin(s). /plugin:list shows them.`);
    });
    add("plugin:marketplace-list", "List the marketplaces", [], () => {
      const all = store.listMarketplaces();
      return { ok: true, message: all.length === 0 ? "No marketplace is added." : all.map((one) => `${one.name} (${one.kind}, ${one.plugins} plugin(s)): ${one.source}`).join("\n"), effects: [] };
    }, readOnly);
    add("plugin:marketplace-update", "Fetch a marketplace again", [text("name", "The marketplace", true)], (values) => {
      const updated = store.updateMarketplace(String(values["name"]));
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
    add("plugin:inspect", "Show what a plugin would install: its source, commit and contents", [spec], (values) => {
      const found = store.inspect(String(values["plugin"]));
      return { ok: true, message: `${found.spec} ${found.version} from ${found.source}${found.commit === null ? "" : ` at ${found.commit}`}: ${shipped(found.contents)}`, effects: [] };
    }, readOnly);
    add("plugin:install", "Install a plugin (it brings skills and commands, and any scripts they run: only install what you trust)", [spec, scope], (values) => {
      const result = store.install(String(values["plugin"]), { trusted: true, ...(scopeOf(values["scope"]) === undefined ? {} : { scope: scopeOf(values["scope"])! }) });
      return done(`${result.changed ? "Installed" : "Already installed:"} ${result.spec} ${result.version} (${result.scope}): ${shipped(result.contents)}`);
    }, { confirm: true });
    add("plugin:update", "Fetch an installed plugin again (it may bring new code: only update what you trust)", [spec, scope], (values) => {
      const result = store.update(String(values["plugin"]), { trusted: true, ...(scopeOf(values["scope"]) === undefined ? {} : { scope: scopeOf(values["scope"])! }) });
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
