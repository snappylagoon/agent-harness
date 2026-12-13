import { basename } from "node:path";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";
import { readInputBytes } from "../Input";
import { confirm } from "./Mcp";

const KINDS = ["marketplace", "plugin", "skills"] as const;
const INSPECT_KINDS = ["plugin", "skills"] as const;
const SCOPES = ["user", "project", "local"] as const;
type Kind = (typeof KINDS)[number];

const KIND_FLAG = flag("kind", "string", "marketplace, plugin or skills (default: plugin when it has an @, else marketplace)", { value: "<kind>" });
const SCOPE_FLAG = flag("scope", "string", "user (default), project or local", { value: "<scope>" });
const TRUSTED_FLAG = flag("trusted", "boolean", "You read what it ships and trust it (a plugin or skill repository is refused without it)");
const YES = flag("yes", "boolean", "Do not ask", { short: "y" });

function oneOf<T extends string>(ctx: Context, name: string, allowed: readonly T[]): T | undefined {
  const value = ctx.flags.string(name);
  if (value === undefined) {
    return undefined;
  }
  if (!(allowed as readonly string[]).includes(value)) {
    throw new UsageError(`--${name} is one of: ${allowed.join(", ")} (got "${value}")`);
  }
  return value as T;
}

const kindOf = (ctx: Context, ref: string): Kind => oneOf(ctx, "kind", KINDS) ?? (ref.includes("@") ? "plugin" : "marketplace");
const scopeOf = (ctx: Context): { scope?: (typeof SCOPES)[number] } => {
  const scope = oneOf(ctx, "scope", SCOPES);
  return scope === undefined ? {} : { scope };
};

const done = (r: { message: string; changed: boolean }): string => `${r.message}${r.changed ? "" : " (no change)"}`;

const ls: Command = {
  path: ["marketplace", "ls"],
  summary: "The marketplaces added, their plugins, what is installed and the skill repositories imported",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha marketplace ls"],
  async run(ctx) {
    const state = await ctx.client.marketplace.list({});
    ctx.print(state, () => {
      const parts = [
        orNone(renderTable(["marketplace", "kind", "plugins", "source"], state.marketplaces.map((m) => [m.name, m.kind, m.plugins, m.source])), state.marketplaces.length, "marketplaces"),
        state.installed.length === 0 ? "no plugins installed" : renderTable(["installed", "scope", "version", "enabled", "present"], state.installed.map((i) => [i.spec, i.scope, i.version, i.enabled, i.present])),
        state.imports.length === 0 ? "no skill repositories imported" : renderTable(["import", "skills", "source"], state.imports.map((i) => [i.name, i.skills, i.source])),
      ];
      return parts.join("\n\n");
    });
  },
};

const inspect: Command = {
  path: ["marketplace", "inspect"],
  summary: "What a plugin or skill repository would bring in, without bringing it in",
  usage: "<ref>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("kind", "string", "plugin (default) or skills", { value: "<kind>" })],
  examples: ["agha marketplace inspect docs-tools@acme", "agha marketplace inspect acme/skills --kind skills"],
  async run(ctx) {
    const kind = oneOf(ctx, "kind", INSPECT_KINDS) ?? "plugin";
    const r = await ctx.client.marketplace.inspect({ kind, ref: ctx.args[0]! });
    ctx.print(r, () =>
      renderPairs([
        ["name", r.name],
        ["kind", r.kind],
        ["version", r.version],
        ["source", r.source],
        ["commit", r.commit],
        ["skills", r.contents.skills],
        ["commands", r.contents.commands],
        ["scripts", r.contents.scripts.join(", ") || "none"],
        ["hooks", r.contents.hooks],
        ["mcp", r.contents.mcp],
        ["agents", r.contents.agents.map((a) => a.name).join(", ") || "none"],
        ["skill folders", r.skillNames.join(", ") || "none"],
      ]),
    );
  },
};

const add: Command = {
  path: ["marketplace", "add"],
  summary: "Add a marketplace, install a plugin (plugin@marketplace), or import a skill repository",
  usage: "<ref>",
  min: 1,
  max: 1,
  client: true,
  flags: [KIND_FLAG, SCOPE_FLAG, TRUSTED_FLAG],
  examples: ["agha marketplace add acme/plugins", "agha marketplace add docs-tools@acme --trusted"],
  async run(ctx) {
    const ref = ctx.args[0]!;
    const r = await ctx.client.marketplace.add({ kind: kindOf(ctx, ref), ref, ...scopeOf(ctx), trusted: ctx.flags.bool("trusted") });
    ctx.print(r, () => done(r));
  },
};

const update: Command = {
  path: ["marketplace", "update"],
  summary: "Fetch again: a git marketplace, an installed plugin, or an imported skill repository",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [KIND_FLAG, SCOPE_FLAG, TRUSTED_FLAG],
  examples: ["agha marketplace update acme", "agha marketplace update docs-tools@acme --trusted"],
  async run(ctx) {
    const ref = ctx.args[0]!;
    const r = await ctx.client.marketplace.update({ kind: kindOf(ctx, ref), ref, ...scopeOf(ctx), trusted: ctx.flags.bool("trusted") });
    ctx.print(r, () => done(r));
  },
};

const rm: Command = {
  path: ["marketplace", "rm"],
  summary: "Remove a marketplace, uninstall a plugin, or delete an imported skill repository",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [KIND_FLAG, SCOPE_FLAG, YES],
  examples: ["agha marketplace rm docs-tools@acme --yes", "agha marketplace rm acme --kind marketplace --yes"],
  async run(ctx) {
    const ref = ctx.args[0]!;
    await confirm(ctx, `remove ${ref}?`, "not removed");
    const r = await ctx.client.marketplace.remove({ kind: kindOf(ctx, ref), ref, ...scopeOf(ctx) });
    ctx.print(r, () => done(r));
  },
};

const setEnabled = (word: "enable" | "disable"): Command => ({
  path: ["marketplace", word],
  summary: `Turn an installed plugin ${word === "enable" ? "on" : "off"} in a scope`,
  usage: "<plugin@marketplace>",
  min: 1,
  max: 1,
  client: true,
  flags: [SCOPE_FLAG],
  examples: [`agha marketplace ${word} docs-tools@acme`],
  async run(ctx) {
    const r = await ctx.client.marketplace.setEnabled({ ref: ctx.args[0]!, enabled: word === "enable", ...scopeOf(ctx) });
    ctx.print(r, () => done(r));
  },
});

const upload: Command = {
  path: ["marketplace", "upload"],
  summary: "Keep a zip of skills as a source; the ref that comes back goes to `marketplace inspect` and `add` with --kind skills",
  usage: "<zip-file|->",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("name", "string", "The import's name (default: the file's name; needed for standard input)", { value: "<name>" })],
  examples: ["agha marketplace upload skills.zip", "cat skills.zip | agha marketplace upload - --name skills.zip"],
  async run(ctx) {
    const source = ctx.args[0]!;
    const name = ctx.flags.string("name") ?? (source === "-" ? undefined : basename(source));
    if (name === undefined) {
      throw new UsageError("a zip read from standard input needs --name <name>");
    }
    const bytes = await readInputBytes(ctx.io, source);
    const r = await ctx.client.marketplace.upload({ name }, bytes, { contentType: "application/zip" });
    ctx.print(r, () => `uploaded ${r.name} (${r.bytes} bytes) as ${r.ref}; next: agha marketplace inspect ${r.ref} --kind skills`);
  },
};

export const MARKETPLACE_COMMANDS: readonly Command[] = [ls, inspect, add, update, rm, setEnabled("enable"), setEnabled("disable"), upload];
