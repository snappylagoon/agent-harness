import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";
import { IN_FLAG, readJsonInput } from "../Input";
import { confirm } from "./Mcp";

type Settings = { sessionType: string; version: number; config: unknown; runtime: { graph: string; harness?: string | null } | null; createdAt: string | null; createdBy: string | null };

const settingsLines = (s: Settings): string =>
  [
    renderPairs([
      ["type", s.sessionType],
      ["version", s.version],
      ["runtime", s.runtime === null ? null : `${s.runtime.graph}${s.runtime.harness ? ` / ${s.runtime.harness}` : ""}`],
      ["created", s.createdAt],
      ["by", s.createdBy],
    ]),
    JSON.stringify(s.config, null, 2),
  ].join("\n");

const ls: Command = {
  path: ["session-types", "ls"],
  summary: "The session types (configuration shared by every tenant)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("active", "boolean", "Only the active types")],
  examples: ["agha session-types ls --active"],
  async run(ctx) {
    const result = await ctx.client.sessionTypes.list({ activeOnly: ctx.flags.bool("active") });
    ctx.print(result, () =>
      orNone(renderTable(["code", "name", "active", "what"], result.items.map((t) => [t.code, t.name, t.active, t.description])), result.items.length, "session types"),
    );
  },
};

const show: Command = {
  path: ["session-types", "show"],
  summary: "One session type",
  usage: "<code>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha session-types show chat"],
  async run(ctx) {
    const result = await ctx.client.sessionTypes.get({ code: ctx.args[0]! });
    const t = result.sessionType;
    ctx.print(result, () =>
      renderPairs([
        ["code", t.code],
        ["name", t.name],
        ["active", t.active],
        ["what", t.description],
      ]),
    );
  },
};

const settingsShow: Command = {
  path: ["session-types", "settings", "show"],
  summary: "The stored settings of a type, the latest or one version",
  usage: "<code>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("version", "number", "A version (the latest when omitted)", { value: "<n>" })],
  examples: ["agha session-types settings show chat", "agha session-types settings show chat --version 2 --json"],
  async run(ctx) {
    const version = ctx.flags.number("version");
    const result = await ctx.client.sessionTypes.settings.get({ code: ctx.args[0]!, ...(version === undefined ? {} : { version }) });
    ctx.print(result, () => (result.settings === null ? `${ctx.args[0]} has no stored settings` : settingsLines(result.settings)));
  },
};

const settingsSet: Command = {
  path: ["session-types", "settings", "set"],
  summary: "Write a new version of a type's settings from a JSON body { config?, runtime? }, merged over the latest or replacing it",
  usage: "<code>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    IN_FLAG,
    flag("replace", "boolean", "The new version is exactly the body; otherwise it is merged over the latest"),
    flag("expected-version", "number", "Refuse when the latest version is not this one (0 for none)", { value: "<n>" }),
  ],
  examples: ["agha session-types settings set chat --in settings.json", "agha session-types settings set chat --in settings.json --expected-version 3"],
  async run(ctx) {
    const body = await readJsonInput(ctx.io, ctx.flags.string("in") ?? "-");
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new UsageError('the body is a JSON object: { "config": {...}, "runtime": {...} }');
    }
    const { config, runtime, ...rest } = body as Record<string, unknown>;
    if (Object.keys(rest).length > 0) {
      throw new UsageError(`unknown body keys: ${Object.keys(rest).join(", ")} (only config and runtime)`);
    }
    const expectedVersion = ctx.flags.number("expected-version");
    const result = await ctx.client.sessionTypes.settings.update({
      code: ctx.args[0]!,
      ...(config === undefined ? {} : { config: config as Record<string, unknown> }),
      ...(runtime === undefined ? {} : { runtime: runtime as { graph: string; harness?: string | null } }),
      replace: ctx.flags.bool("replace"),
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
    });
    ctx.print(result, () => `${result.changed ? "saved" : "no change"}: ${ctx.args[0]} is at version ${result.settings.version}`);
  },
};

const settingsVersions: Command = {
  path: ["session-types", "settings", "versions"],
  summary: "Every version of a type's settings, newest first",
  usage: "<code>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha session-types settings versions chat"],
  async run(ctx) {
    const result = await ctx.client.sessionTypes.settings.versions({ code: ctx.args[0]! });
    ctx.print(result, () =>
      orNone(renderTable(["version", "created", "by", "runtime"], result.items.map((s) => [s.version, s.createdAt, s.createdBy, s.runtime?.graph])), result.items.length, "versions"),
    );
  },
};

/** The version arguments of a diff: `[from [to]]`, whole numbers (0 is the empty layer). */
export function versionArgs(args: readonly string[]): { from?: number; to?: number } {
  const [from, to] = args.map((a) => {
    const n = Number(a);
    if (!Number.isInteger(n) || n < 0) {
      throw new UsageError(`a version is a whole number, got "${a}"`);
    }
    return n;
  });
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

interface DiffResult {
  readonly from: number | string;
  readonly to: number | string;
  readonly identical: boolean;
  readonly changes: readonly { path: string; op: string; before?: unknown; after?: unknown }[];
  readonly text: readonly { path: string; hunks: readonly { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: readonly string[] }[] }[];
}

/** A diff for people: the structural changes, then the unified text hunks. */
export function renderDiff(d: DiffResult): string {
  if (d.identical) {
    return `version ${d.from} and version ${d.to} are identical`;
  }
  const show = (v: unknown): string => (v === undefined ? "-" : JSON.stringify(v));
  const out = [`version ${d.from} -> ${d.to}`];
  if (d.changes.length > 0) {
    out.push("", renderTable(["path", "op", "before", "after"], d.changes.map((c) => [c.path, c.op, show(c.before), show(c.after)])));
  }
  for (const t of d.text) {
    out.push("", `--- ${t.path}`);
    for (const h of t.hunks) {
      out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines);
    }
  }
  return out.join("\n");
}

const settingsDiff: Command = {
  path: ["session-types", "settings", "diff"],
  summary: "What changed between two versions of a type's settings (the latest against the one before when no version is given)",
  usage: "<code> [<from> [<to>]]",
  min: 1,
  max: 3,
  client: true,
  flags: [],
  examples: ["agha session-types settings diff chat", "agha session-types settings diff chat 1 3 --json"],
  async run(ctx) {
    const result = await ctx.client.sessionTypes.settings.diff({ code: ctx.args[0]!, ...versionArgs(ctx.args.slice(1)) });
    ctx.print(result, () => renderDiff(result));
  },
};

const settingsRestore: Command = {
  path: ["session-types", "settings", "restore"],
  summary: "Put an old version of a type's settings back as a new version",
  usage: "<code> <version>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" }), flag("expected-version", "number", "Refuse when the latest version is not this one (0 for none)", { value: "<n>" })],
  examples: ["agha session-types settings restore chat 2 --yes", "agha session-types settings restore chat 2 --yes --expected-version 3"],
  async run(ctx) {
    const version = versionArgs([ctx.args[1]!]).from!;
    await confirm(ctx, `Restore settings of ${ctx.args[0]} to version ${version}?`, "restore declined");
    const expectedVersion = ctx.flags.number("expected-version");
    const result = await ctx.client.sessionTypes.settings.restore({ code: ctx.args[0]!, version, ...(expectedVersion === undefined ? {} : { expectedVersion }) });
    ctx.print(result, () => `${result.changed ? "restored" : "no change"}: ${ctx.args[0]} is at version ${result.settings.version}`);
  },
};

export const TYPE_COMMANDS: readonly Command[] = [
  ls,
  show,
  settingsShow,
  settingsSet,
  settingsVersions,
  { ...settingsVersions, path: ["session-types", "settings", "history"] },
  settingsDiff,
  settingsRestore,
];
