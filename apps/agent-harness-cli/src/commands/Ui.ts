import { resolve } from "node:path";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderPairs, renderTable, shorten } from "../Format";

// `agha ui plugins ...` (docs/specs/UI_PLUGINS_PLAN.md 6.4): the UI plugins of the engine's own machine. A folder is read by the engine, so the
// path is made absolute here and must be reachable from where the engine runs. Works against the engine alone, no app.

type Applied = { readonly application: string; readonly nextStep?: string | undefined; readonly problems?: readonly string[] | undefined };

const showApplied = (result: Applied): string =>
  [`${result.application}`, ...(result.nextStep === undefined ? [] : [`next: ${result.nextStep}`]), ...(result.problems ?? []).map((problem) => `  - ${problem}`)].join("\n");

/** A failed application is the command's failure (exit 1) after the result printed. */
const exitOf = (result: Applied): number => (result.application === "failed" ? 1 : 0);

const ls: Command = {
  path: ["ui", "plugins", "ls"],
  summary: "The installed UI plugins: status, version, entries and the last error",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha ui plugins ls"],
  async run(ctx) {
    const page = await ctx.client.ui.plugins.list();
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["id", "version", "status", "entries", "last error"],
          page.items.map((p) => [p.id, p.version, p.status, p.entries.length, shorten(p.lastError, 60)]),
        ),
        page.items.length,
        "ui plugins",
      ),
    );
  },
};

const validate: Command = {
  path: ["ui", "plugins", "validate"],
  summary: "Check a plugin folder without installing it: every problem, named",
  usage: "<folder>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha ui plugins validate ./my-plugin"],
  async run(ctx) {
    const result = await ctx.client.ui.plugins.validate({ path: resolve(ctx.args[0]!) });
    ctx.print(result, () =>
      [
        renderPairs([
          ["ok", result.ok],
          ["plugin", result.plugin ?? null],
          ["version", result.version ?? null],
          ["entries", result.entries.map((e) => `${e.id} (${e.slot}, ${e.kind})`).join(", ") || null],
        ]),
        ...result.problems.map((problem) => `  - ${problem}`),
      ].join("\n"),
    );
    return result.ok ? 0 : 1;
  },
};

const install: Command = {
  path: ["ui", "plugins", "install"],
  summary: "Install a plugin folder (as a preview unless --active); an incompatible plugin is refused before anything is written",
  usage: "<folder>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("preview", "boolean", "Install as a preview (the default): shown only to a window that asks for previews"),
    flag("active", "boolean", "Install as active: served to every window"),
    flag("accept-risk", "string", "Install an incompatible plugin anyway: the running host version it was checked against (covers this plugin version on that host only)", { value: "<host-version>" }),
  ],
  examples: ["agha ui plugins install ./my-plugin", "agha ui plugins install ./my-plugin --active"],
  async run(ctx) {
    if (ctx.flags.bool("preview") && ctx.flags.bool("active")) {
      throw new UsageError("give --preview or --active, not both");
    }
    const path = resolve(ctx.args[0]!);
    const host = ctx.flags.string("accept-risk");
    let acceptRisk: { plugin: string; version: string; host: string } | undefined;
    if (host !== undefined) {
      const found = await ctx.client.ui.plugins.validate({ path });
      if (found.plugin === undefined || found.version === undefined) {
        throw new UsageError(`cannot name the plugin to accept the risk for: ${found.problems.join("; ")}`);
      }
      acceptRisk = { plugin: found.plugin, version: found.version, host };
    }
    const result = await ctx.client.ui.plugins.install({ path, status: ctx.flags.bool("active") ? "active" : "preview", ...(acceptRisk === undefined ? {} : { acceptRisk }) });
    ctx.print(result, () => [result.plugin === undefined ? "" : `${result.plugin} ${result.version ?? ""}`.trim(), showApplied(result)].filter((line) => line !== "").join("\n"));
    return exitOf(result);
  },
};

const setStatus =
  (verb: "enable" | "disable"): Command => ({
    path: ["ui", "plugins", verb],
    summary: verb === "enable" ? "Serve an installed plugin to every window (status active)" : "Stop serving an installed plugin (status disabled); its files stay",
    usage: "<id>",
    min: 1,
    max: 1,
    client: true,
    flags: [],
    examples: [`agha ui plugins ${verb} my-plugin`],
    async run(ctx: Context) {
      const result = await ctx.client.ui.plugins.setStatus({ id: ctx.args[0]!, status: verb === "enable" ? "active" : "disabled" });
      ctx.print(result, () => showApplied(result));
      return exitOf(result);
    },
  });

const restore: Command = {
  path: ["ui", "plugins", "restore"],
  summary: "Put an older version of a plugin back (a new version, through every check of an install)",
  usage: "<id> <version>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha ui plugins restore my-plugin 1"],
  async run(ctx) {
    const version = Number(ctx.args[1]);
    if (!Number.isInteger(version) || version < 1) {
      throw new UsageError("<version> is a version number, 1 or more");
    }
    const result = await ctx.client.ui.plugins.restore({ id: ctx.args[0]!, version });
    ctx.print(result, () => showApplied(result));
    return exitOf(result);
  },
};

export const UI_COMMANDS: readonly Command[] = [ls, validate, install, setStatus("enable"), setStatus("disable"), restore];
