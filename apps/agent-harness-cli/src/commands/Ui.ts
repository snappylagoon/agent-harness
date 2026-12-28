import "@agent-harness/host/PluginBindings";
import { type FSWatcher, existsSync, readFileSync, statSync, watch } from "node:fs";
import { basename, join, resolve } from "node:path";

import type { AgentClient } from "@agent-harness/client-sdk";
import { buildAndCheckUiPluginFolder, ensureUiPluginModuleBuilt } from "@agent-harness/plugin-ui/Check";
import { scaffoldUiPlugin } from "@agent-harness/plugin-ui/Scaffold";
import { UI_PLUGIN_MANIFEST_FILE, UiPluginStatus } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { connect } from "../Connect";
import { EXIT } from "../Exit";
import { orNone, renderPairs, renderTable, shorten } from "../Format";


type Applied = {
  readonly application: string;
  readonly plugin?: string | undefined;
  readonly version?: string | undefined;
  readonly documentVersion?: number | undefined;
  readonly nextStep?: string | undefined;
  readonly problems?: readonly string[] | undefined;
};

type InstallStatus = typeof UiPluginStatus.Preview | typeof UiPluginStatus.Active;

const WATCH_DEBOUNCE_MS = 150;
const IGNORED_WATCH_OUTPUTS: ReadonlySet<string> = new Set(["module.js", "module.css", "module.js.map", "module.css.map", ".status"]);

const showApplied = (result: Applied): string =>
  [`${result.application}`, ...(result.nextStep === undefined ? [] : [`next: ${result.nextStep}`]), ...(result.problems ?? []).map((problem) => `  - ${problem}`)].join("\n");

const showInstalled = (result: Applied): string =>
  [result.plugin === undefined ? "" : `${result.plugin} ${result.version ?? ""}`.trim(), showApplied(result)].filter((line) => line !== "").join("\n");

const exitOf = (result: Applied): number => (result.application === "failed" ? 1 : 0);

function readManifestId(folder: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(folder, UI_PLUGIN_MANIFEST_FILE), "utf8")) as { id?: unknown };
    return typeof parsed.id === "string" && parsed.id !== "" ? parsed.id : undefined;
  } catch {
    return undefined;
  }
}

export function isIgnoredUiPluginWatchPath(filename: string | null | undefined): boolean {
  if (filename === null || filename === undefined || filename === "") {
    return false;
  }
  const normalized = filename.replaceAll("\\", "/").replace(/^\.\//, "");
  const parts = normalized.split("/").filter((part) => part !== "");
  const leaf = parts[parts.length - 1] ?? "";
  if (IGNORED_WATCH_OUTPUTS.has(normalized) || IGNORED_WATCH_OUTPUTS.has(leaf)) {
    return true;
  }
  return parts.some((part) => part.startsWith(".agh-ui-") || part === "node_modules" || part === ".git");
}

function explicitStatusFlag(ctx: Context): InstallStatus | undefined {
  const preview = ctx.flags.bool("preview");
  const active = ctx.flags.bool("active");
  if (preview && active) {
    throw new UsageError("give --preview or --active, not both");
  }
  return active ? UiPluginStatus.Active : preview ? UiPluginStatus.Preview : undefined;
}

async function resolveApplyStatus(client: AgentClient, folder: string, explicit: InstallStatus | undefined): Promise<InstallStatus> {
  if (explicit !== undefined) {
    return explicit;
  }
  const id = readManifestId(folder) ?? basename(folder);
  const listed = await client.ui.plugins.list();
  const current = listed.items.find((item) => item.id === id);
  return current?.status === UiPluginStatus.Active ? UiPluginStatus.Active : UiPluginStatus.Preview;
}

async function buildAndInstallWithClient(
  client: AgentClient,
  ctx: Context,
  folder: string,
  options: { readonly status: InstallStatus; readonly acceptRiskHost?: string | undefined; readonly build: boolean },
): Promise<Applied> {
  if (options.build) {
    const built = await ensureUiPluginModuleBuilt(folder, { env: ctx.io.env });
    if (built.problems.length > 0) {
      return { application: "failed", problems: built.problems };
    }
  }
  let acceptRisk: { plugin: string; version: string; host: string } | undefined;
  if (options.acceptRiskHost !== undefined) {
    const found = await client.ui.plugins.validate({ path: folder });
    if (found.plugin === undefined || found.version === undefined) {
      throw new UsageError(`cannot name the plugin to accept the risk for: ${found.problems.join("; ")}`);
    }
    acceptRisk = { plugin: found.plugin, version: found.version, host: options.acceptRiskHost };
  }
  return client.ui.plugins.install({
    path: folder,
    status: options.status,
    ...(acceptRisk === undefined ? {} : { acceptRisk }),
  });
}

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

const newCommand: Command = {
  path: ["ui", "plugins", "new"],
  summary: "Scaffold a UI plugin folder atomically (offline by default; --install or --active also builds and installs it)",
  usage: "<folder>",
  min: 1,
  max: 1,
  client: false,
  flags: [
    flag("id", "string", "Plugin id (lowercase letters, digits, '-' and '_'; defaults to the folder name)", { value: "<id>" }),
    flag("name", "string", "Display title of the plugin (defaults to a title derived from the id)", { value: "<title>" }),
    flag("template", "string", "Starter template: manifest (default), module or composer", { value: "<template>" }),
    flag("install", "boolean", "Build and install the scaffolded folder on the running server (as a preview unless --active)"),
    flag("preview", "boolean", "Install as a preview when --install is set"),
    flag("active", "boolean", "Build and install the scaffolded folder on the running server as active"),
  ],
  examples: [
    "agha ui plugins new ./my-plugin --template module",
    "agha ui plugins new ./my-plugin --id my-plugin --name \"My Plugin\" --template module --install",
  ],
  async run(ctx) {
    const explicit = explicitStatusFlag(ctx);
    const wantsInstall = ctx.flags.bool("install") || explicit !== undefined;
    const target = resolve(ctx.args[0]!);
    const idFlag = ctx.flags.string("id");
    const nameFlag = ctx.flags.string("name");
    const templateFlag = ctx.flags.string("template");
    let made;
    try {
      made = scaffoldUiPlugin({
        target,
        ...(idFlag === undefined ? {} : { id: idFlag }),
        ...(nameFlag === undefined ? {} : { name: nameFlag }),
        ...(templateFlag === undefined ? {} : { template: templateFlag }),
        env: ctx.io.env,
      });
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    if (!wantsInstall) {
      ctx.print(made, () =>
        [
          `made ${made.folder}`,
          `files: ${made.files.join(", ")}`,
          `next: agha ui plugins check ${made.folder}`,
        ].join("\n"),
      );
      return EXIT.ok;
    }
    const status: InstallStatus = explicit ?? UiPluginStatus.Preview;
    const connection = await connect(ctx.settings, ctx.io);
    try {
      const installed = await buildAndInstallWithClient(connection.client, ctx, made.folder, { status, build: true });
      const payload = { ...made, install: installed };
      ctx.print(payload, () => [`made ${made.folder}`, showInstalled(installed)].join("\n"));
      return exitOf(installed);
    } finally {
      await connection.close().catch(() => undefined);
    }
  },
};

const check: Command = {
  path: ["ui", "plugins", "check"],
  summary: "Build module source (if present), typecheck and validate a plugin folder locally without a server",
  usage: "[<folder>]",
  min: 0,
  max: 1,
  client: false,
  flags: [
    flag("no-build", "boolean", "Validate the files as they sit on disk without building src/index.tsx first"),
  ],
  examples: ["agha ui plugins check", "agha ui plugins check ./my-plugin"],
  async run(ctx) {
    const folder = resolve(ctx.args[0] ?? ".");
    const result = await buildAndCheckUiPluginFolder(folder, {
      build: !ctx.flags.bool("no-build"),
      env: ctx.io.env,
    });
    ctx.print(result, () => {
      if (result.findings.length === 0) {
        return [
          renderPairs([
            ["ok", result.ok],
            ["plugin", result.plugin ?? null],
            ["version", result.version ?? null],
            ["built", result.built],
            ["entries", result.entries.map((e) => `${e.id} (${e.slot}, ${e.kind})`).join(", ") || null],
          ]),
          `${result.folder}: no findings`,
        ].join("\n");
      }
      return result.findings.map((finding) => `${finding.level.padEnd(7)} ${finding.path}: ${finding.text}`).join("\n");
    });
    return result.ok ? EXIT.ok : EXIT.failure;
  },
};

const validate: Command = {
  path: ["ui", "plugins", "validate"],
  summary: "Check a plugin folder against the running host without installing it (builds src/index.tsx first when present)",
  usage: "<folder>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("no-build", "boolean", "Skip building src/index.tsx before asking the host to validate"),
  ],
  examples: ["agha ui plugins validate ./my-plugin"],
  async run(ctx) {
    const path = resolve(ctx.args[0]!);
    const buildProblems = ctx.flags.bool("no-build") ? [] : (await ensureUiPluginModuleBuilt(path, { env: ctx.io.env })).problems;
    const hostResult = await ctx.client.ui.plugins.validate({ path });
    const problems = [...buildProblems, ...hostResult.problems.filter((problem) => !buildProblems.includes(problem))];
    const result = { ...hostResult, ok: problems.length === 0 && hostResult.ok, problems };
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
    return result.ok ? EXIT.ok : EXIT.failure;
  },
};

const install: Command = {
  path: ["ui", "plugins", "install"],
  summary: "Install a plugin folder (builds module source if present; as a preview unless --active); an incompatible plugin is refused before anything is written",
  usage: "<folder>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("preview", "boolean", "Install as a preview (the default): shown only to a window that asks for previews"),
    flag("active", "boolean", "Install as active: served to every window"),
    flag("no-build", "boolean", "Skip building src/index.tsx before installing"),
    flag("accept-risk", "string", "Install an incompatible plugin anyway: the running host version it was checked against (covers this plugin version on that host only)", { value: "<host-version>" }),
  ],
  examples: ["agha ui plugins install ./my-plugin", "agha ui plugins install ./my-plugin --active"],
  async run(ctx) {
    const explicit = explicitStatusFlag(ctx);
    const path = resolve(ctx.args[0]!);
    const result = await buildAndInstallWithClient(ctx.client, ctx, path, {
      status: explicit ?? UiPluginStatus.Preview,
      acceptRiskHost: ctx.flags.string("accept-risk"),
      build: !ctx.flags.bool("no-build"),
    });
    ctx.print(result, () => showInstalled(result));
    return exitOf(result);
  },
};

const apply: Command = {
  path: ["ui", "plugins", "apply"],
  summary: "Build, validate and install or update a plugin folder on the running host (keeps active status on re-apply)",
  usage: "[<folder>]",
  min: 0,
  max: 1,
  client: true,
  flags: [
    flag("preview", "boolean", "Install as a preview even when the plugin is already active"),
    flag("active", "boolean", "Install as active: served to every window"),
    flag("no-build", "boolean", "Skip building src/index.tsx before applying"),
    flag("accept-risk", "string", "Install an incompatible plugin anyway: the running host version it was checked against", { value: "<host-version>" }),
  ],
  examples: ["agha ui plugins apply", "agha ui plugins apply ./my-plugin --active"],
  async run(ctx) {
    const explicit = explicitStatusFlag(ctx);
    const path = resolve(ctx.args[0] ?? ".");
    const status = await resolveApplyStatus(ctx.client, path, explicit);
    const result = await buildAndInstallWithClient(ctx.client, ctx, path, {
      status,
      acceptRiskHost: ctx.flags.string("accept-risk"),
      build: !ctx.flags.bool("no-build"),
    });
    const out = { ...result, status };
    ctx.print(out, () => showInstalled(result));
    return exitOf(result);
  },
};

const stampOf = (): string => new Date().toISOString().slice(11, 19);

const watchCommand: Command = {
  path: ["ui", "plugins", "watch"],
  summary: "Watch ui.plugin.json and src/ in a plugin folder, rebuilding and applying edits live until stopped",
  usage: "[<folder>]",
  min: 0,
  max: 1,
  client: true,
  flags: [
    flag("preview", "boolean", "Apply as a preview"),
    flag("active", "boolean", "Apply as active: served to every window"),
    flag("accept-risk", "string", "Install an incompatible plugin anyway: the running host version it was checked against", { value: "<host-version>" }),
  ],
  examples: ["agha ui plugins watch", "agha ui plugins watch ./my-plugin --active"],
  async run(ctx) {
    const explicit = explicitStatusFlag(ctx);
    const folder = resolve(ctx.args[0] ?? ".");
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      throw new UsageError(`"${folder}" is not a folder`);
    }
    const acceptRiskHost = ctx.flags.string("accept-risk");
    const emitStep = async (trigger: string): Promise<void> => {
      const time = stampOf();
      try {
        const status = await resolveApplyStatus(ctx.client, folder, explicit);
        const result = await buildAndInstallWithClient(ctx.client, ctx, folder, { status, acceptRiskHost, build: true });
        if (ctx.json) {
          ctx.io.stdout(`${JSON.stringify({ time, trigger, status, ...result })}\n`);
        } else if (result.application === "failed") {
          const lines = [`[${time}] failed (${trigger})`, ...(result.problems ?? []).map((problem) => `  - ${problem}`)];
          ctx.io.stdout(`${lines.join("\n")}\n`);
        } else {
          ctx.io.stdout(`[${time}] applied ${result.plugin ?? basename(folder)} ${result.version ?? ""} (${status}, ${trigger})\n`.replace(/ +/g, " "));
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (ctx.json) {
          ctx.io.stdout(`${JSON.stringify({ time, trigger, application: "failed", problems: [message] })}\n`);
        } else {
          ctx.io.stdout(`[${time}] failed (${trigger})\n  - ${message}\n`);
        }
      }
    };

    await emitStep("initial");
    if (ctx.io.signal?.aborted === true) {
      return EXIT.interrupted;
    }

    const watchers: FSWatcher[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    type DrainState = { readonly phase: "idle" } | { readonly phase: "draining"; readonly next: string | null };
    let state: DrainState = { phase: "idle" };

    const drain = async (first: string): Promise<void> => {
      if (state.phase === "draining") {
        state = { phase: "draining", next: first };
        return;
      }
      state = { phase: "draining", next: first };
      try {
        while (state.phase === "draining" && state.next !== null && ctx.io.signal?.aborted !== true) {
          const trigger = state.next;
          state = { phase: "draining", next: null };
          await emitStep(trigger);
        }
      } finally {
        state = { phase: "idle" };
      }
    };

    const schedule = (relativeName: string): void => {
      if (isIgnoredUiPluginWatchPath(relativeName)) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void drain(relativeName), WATCH_DEBOUNCE_MS);
    };

    const watchTarget = (target: string, prefix = ""): void => {
      if (!existsSync(target)) {
        return;
      }
      try {
        if (statSync(target).isDirectory()) {
          watchers.push(
            watch(target, { recursive: true }, (_event, filename) => {
              const name = typeof filename === "string" && filename !== "" ? `${prefix}${filename.replaceAll("\\", "/")}` : `${prefix}.`;
              schedule(name);
            }),
          );
        } else {
          watchers.push(watch(target, () => schedule(prefix || basename(target))));
        }
      } catch {
        try {
          watchers.push(watch(target, () => schedule(prefix || basename(target))));
        } catch {
        }
      }
    };

    watchTarget(join(folder, UI_PLUGIN_MANIFEST_FILE), UI_PLUGIN_MANIFEST_FILE);
    if (existsSync(join(folder, "src"))) {
      watchTarget(join(folder, "src"), "src/");
    } else {
      watchTarget(folder, "");
    }

    try {
      await new Promise<void>((done) => {
        const signal = ctx.io.signal;
        if (signal === undefined) {
          return;
        }
        if (signal.aborted) {
          done();
        } else {
          signal.addEventListener("abort", () => done(), { once: true });
        }
      });
      return EXIT.interrupted;
    } finally {
      clearTimeout(timer);
      for (const watcher of watchers.splice(0)) {
        watcher.close();
      }
    }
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

export const UI_COMMANDS: readonly Command[] = [ls, newCommand, check, validate, install, apply, watchCommand, setStatus("enable"), setStatus("disable"), restore];
