import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

import { UI_CONTRACT, definePlugin, PluginCapability } from "@agent-harness/kernel";
import { PluginOrigin, UI_PLUGIN_MANIFEST_FILE, UI_PLUGIN_READ_OPS, UI_PLUGIN_TOOLS, UI_PLUGIN_WRITE_OPS, UiPluginReadOp, UiPluginStatus, UiPluginWriteOp, uiPluginUnmetMessages } from "@agent-harness/protocol/wire";
import type { UiPluginAcceptRisk, UiPluginInstallResult, UiPluginListItem, UiPluginValidateResult } from "@agent-harness/protocol/wire";

import { uiSdkDeclarations } from "@agent-harness/ui-sdk/Declarations";
import { uiComposerTemplateDir, uiModuleBuildCli, UI_MODULE_PROBLEM_PREFIX, UI_MODULE_SOURCE_ENTRIES, uiModuleTemplateDir, UI_SDK_DECLARATION_FILE } from "@agent-harness/ui-sdk/Template";

import { UI_DOC_TEMPLATES, uiPluginDocTopics, uiPluginDocs, uiScaffoldContract } from "./Docs";
import { previewHandler } from "./Preview";
import { UI_PLUGINS_DIR_ENV, installPlugin, listPlugins, moduleFilesOf, readPlugin, setStatus, snapshotOf, validateFolder } from "./Store";
import type { IHostFacts } from "./Store";

/**
 * Plugin `ui-tools`: the two tools the agent builds a UI plugin with (docs/UI_PLUGINS.md). `ui_plugin_read` (access read, no approval) has the ops `docs`, `list` and
 * `validate`; `ui_plugin_write` (access write, a person approves every call) has `scaffold`, `install`, `disable`, `restore` and `preview`. The agent works in a workspace
 * folder of its own; only op `install` writes the live folder (`ui-plugins`' folder), and a person approves it (the hook `builtin:ui_install_gate` and the write access of
 * the tool). The typed result of an install, not a log, says whether the plugin is live.
 */
/** One run of a child process: what `ui_plugin_read` op `validate` asks of its runner. */
export interface IUiToolRun {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
}
export type UiToolRunResult = { readonly status: "done"; readonly code: number; readonly output: string } | { readonly status: "missing" } | { readonly status: "timeout" };
export type UiToolRunner = (run: IUiToolRun) => Promise<UiToolRunResult>;

/** The default runner: a child process with a timeout; a command that is not on the PATH is `missing`, never a crash. */
export const spawnRunner: UiToolRunner = (run) =>
  new Promise((done) => {
    let output = "";
    let settled = false;
    const finish = (result: UiToolRunResult): void => {
      if (!settled) {
        settled = true;
        done(result);
      }
    };
    const child = spawn(run.command, [...run.args], { cwd: run.cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      finish({ status: "timeout" });
    }, run.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      finish(error.code === "ENOENT" ? { status: "missing" } : { status: "done", code: 1, output: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish({ status: "done", code: code ?? 1, output });
    });
  });

type Input = Readonly<Record<string, unknown>>;
type Call = { readonly extras?: { readonly conversationId?: unknown } };

const BUILD_TIMEOUT_MS = 60_000;
const NO_BUN = "a module is built with Bun and `bun` is not on the PATH: install Bun in the workspace, then call ui_plugin_read op validate again";

export interface IUiToolsOptions {
  /** Runs the child `bun` that builds and typechecks a module (default: a real child process). Tests give a fake. */
  readonly runner?: UiToolRunner;
  /** The live folder of installed plugins (default: the environment variable `AGENT_HARNESS_UI_PLUGINS_DIR`). */
  readonly directory?: string;
  /** The running version, for `engines.harness` (default: `AGENT_HARNESS_VERSION`). */
  readonly hostVersion?: string;
}

const FALLBACK_HOST_VERSION = "0.1.0";
/** The templates `ui_plugin_write` op `scaffold` takes. */
const UI_SCAFFOLD_TEMPLATES: string[] = [...UI_DOC_TEMPLATES];
const PLUGIN_ID = /^[a-z0-9][a-z0-9_-]*$/;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const str = (input: Input, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const json = (value: unknown): string => JSON.stringify(value, null, 2);

/** The manifest a scaffold writes: a nav item that opens a panel, and a Settings tab with the same notes. The one place of the template. */
export function scaffoldManifest(id: string, name: string): Record<string, unknown> {
  return {
    id,
    name,
    version: "0.1.0",
    contract: 1,
    manifestVersion: 1,
    source: "workspace",
    entries: [
      {
        id: `${id}.nav`,
        slot: "app.nav.item",
        order: 900,
        kind: "panel",
        title: name,
        icon: "puzzle",
        blocks: [{ kind: "markdown", text: `# ${name}\n\nEdit ui.plugin.json.` }],
      },
      {
        id: `${id}.settings`,
        slot: "settings.tab",
        order: 900,
        kind: "panel",
        title: name,
        blocks: [{ kind: "key_value", rows: [{ label: "Plugin", value: id }, { label: "Version", value: "0.1.0" }] }],
      },
    ],
  };
}

/** The module template (the SDK's `templates/module`, or `templates/composer`) copied into `target` with the id and name filled in. */
export function writeModuleScaffold(target: string, id: string, name: string, templateDir: string = uiModuleTemplateDir()): void {
  cpSync(templateDir, target, { recursive: true });
  const manifestPath = join(target, UI_PLUGIN_MANIFEST_FILE);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  const entries = (manifest["entries"] as Record<string, unknown>[]).map((entry) => ({ ...entry, id: `${id}.panel`, title: name }));
  writeFileSync(manifestPath, `${json({ ...manifest, id, name, entries })}\n`);
  const packagePath = join(target, "package.json");
  writeFileSync(packagePath, `${json({ ...JSON.parse(readFileSync(packagePath, "utf8")), name: id })}\n`);
  writeFileSync(join(target, "CHANGELOG.md"), scaffoldChangelog(name));
}

/** The two read-only files every scaffold carries: the SDK types (`sdk.d.ts`) and the contract of the template's slot (`CONTRACT.md`). */
export function writeScaffoldContext(target: string, template: string): void {
  writeFileSync(join(target, UI_SDK_DECLARATION_FILE), uiSdkDeclarations());
  writeFileSync(join(target, "CONTRACT.md"), uiScaffoldContract(template));
}

const CONTEXT_NOTE = `${UI_SDK_DECLARATION_FILE} (the SDK types) and CONTRACT.md (the slot's contract) are read only: read them, do not edit them`;

export const scaffoldChangelog = (name: string): string => `# ${name}\n\n## 0.1.0\n\n- First version.\n`;

const inside = (parent: string, child: string): boolean => {
  const path = relative(resolve(parent), resolve(child));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
};

const asRisk = (value: unknown): UiPluginAcceptRisk | undefined => {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  return typeof record["plugin"] === "string" && typeof record["version"] === "string" && typeof record["host"] === "string" ? { plugin: record["plugin"], version: record["version"], host: record["host"] } : undefined;
};

const summaryOf = (manifest: Record<string, unknown> | null | undefined): UiPluginValidateResult["entries"] =>
  (Array.isArray(manifest?.["entries"]) ? (manifest["entries"] as Record<string, unknown>[]) : []).map((entry) => ({
    id: String(entry["id"]),
    slot: String(entry["slot"]),
    kind: String(entry["kind"]),
    ...(typeof entry["label"] === "string" ? { label: entry["label"] } : typeof entry["title"] === "string" ? { label: entry["title"] } : {}),
  }));

export default definePlugin<IUiToolsOptions>({
  name: "ui-tools",
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  apply(ctx, options) {
    const live = (): string => {
      const given = options.directory ?? process.env[UI_PLUGINS_DIR_ENV];
      if (given === undefined || given === "") {
        throw new Error("no UI plugins folder is set: the host did not mount `ui-plugins`");
      }
      return resolve(given);
    };
    const host: IHostFacts = { hostContract: UI_CONTRACT, hostVersion: options.hostVersion ?? process.env["AGENT_HARNESS_VERSION"] ?? FALLBACK_HOST_VERSION };
    const runner = options.runner ?? spawnRunner;
    /** Build and typecheck a module folder in a child `bun`; the problems come back as sentences. */
    const buildModule = async (folder: string): Promise<string[]> => {
      const run = await runner({ command: "bun", args: [uiModuleBuildCli(), folder], cwd: folder, timeoutMs: BUILD_TIMEOUT_MS });
      if (run.status === "missing") {
        return [NO_BUN];
      }
      if (run.status === "timeout") {
        return [`the module build did not finish in ${BUILD_TIMEOUT_MS / 1000} seconds and was stopped`];
      }
      const lines = run.output.split(/\r?\n/).filter((line) => line.startsWith(UI_MODULE_PROBLEM_PREFIX)).map((line) => line.slice(UI_MODULE_PROBLEM_PREFIX.length));
      return run.code === 0 || lines.length > 0 ? lines : [`the module build failed (exit ${run.code}): ${run.output.trim().slice(0, 500)}`];
    };
    const folderArg = (input: Input, key: string): string => {
      const folder = str(input, key);
      if (folder === "" || !isAbsolute(folder)) {
        throw new Error(`\`${key}\` is the absolute path of a folder`);
      }
      return resolve(folder);
    };

    const previewOp = previewHandler();

    const scaffoldOp = async (input: Input): Promise<string> => {
      const id = str(input, "plugin_id");
      const name = str(input, "name");
      const template = str(input, "template") || "manifest";
      if (!PLUGIN_ID.test(id) || id.length > 60) {
        throw new Error(`"${id}" is not a plugin id: lowercase letters, digits, "-" and "_"`);
      }
      if (name === "") {
        throw new Error("a plugin needs a name");
      }
      if (!UI_SCAFFOLD_TEMPLATES.includes(template)) {
        throw new Error(`template is ${UI_SCAFFOLD_TEMPLATES.map((each) => `"${each}"`).join(", ")}, not "${template}"`);
      }
      const workspace = folderArg(input, "workspace");
      const target = join(workspace, id);
      let liveFolder: string | null = null;
      try {
        liveFolder = live();
      } catch {
        // no live folder is set: nothing to protect from here
      }
      if (liveFolder !== null && (inside(liveFolder, target) || inside(target, liveFolder))) {
        throw new Error("the workspace is the live plugins folder (or holds it): work in a scratch folder and install from there");
      }
      if (existsSync(target)) {
        throw new Error(`"${target}" exists; choose another id or workspace, nothing is replaced`);
      }
      mkdirSync(target, { recursive: true });
      if (template === "module" || template === "composer") {
        writeModuleScaffold(target, id, name, template === "composer" ? uiComposerTemplateDir() : uiModuleTemplateDir());
        writeScaffoldContext(target, template);
        return `created ${target}: ${UI_PLUGIN_MANIFEST_FILE}, package.json, src/index.tsx, CHANGELOG.md, ${UI_SDK_DECLARATION_FILE} and CONTRACT.md (${CONTEXT_NOTE}). Edit src/index.tsx, then call ${UI_PLUGIN_TOOLS.read} op validate with folder "${target}": it builds module.js and typechecks.`;
      }
      writeFileSync(join(target, UI_PLUGIN_MANIFEST_FILE), `${json(scaffoldManifest(id, name))}\n`);
      writeFileSync(join(target, "CHANGELOG.md"), scaffoldChangelog(name));
      writeScaffoldContext(target, template);
      return `created ${target}: ${UI_PLUGIN_MANIFEST_FILE}, CHANGELOG.md, ${UI_SDK_DECLARATION_FILE} and CONTRACT.md (${CONTEXT_NOTE}). Edit the manifest, then call ${UI_PLUGIN_TOOLS.read} op validate with folder "${target}".`;
    };

    const docsOp = async (input: Input): Promise<string> => uiPluginDocs(str(input, "topic"));

    const validateOp = async (input: Input): Promise<string> => {
      const folder = folderArg(input, "folder");
      let check = validateFolder(folder, host);
      const buildProblems: string[] = [];
      const source = UI_MODULE_SOURCE_ENTRIES.find((file) => existsSync(join(folder, file)));
      if (check.manifest !== undefined && moduleFilesOf(check.manifest).length > 0 && source !== undefined) {
        buildProblems.push(...(await buildModule(folder)));
        check = validateFolder(folder, host);
      }
      const problems = [...buildProblems, ...check.problems, ...(check.unmet === null ? [] : uiPluginUnmetMessages(check.unmet))];
      const result: UiPluginValidateResult = {
        ok: problems.length === 0,
        problems,
        ...(check.unmet === null ? {} : { refusal: { code: "incompatible" as const, unmet: check.unmet } }),
        ...(typeof check.manifest?.["id"] === "string" ? { plugin: check.manifest["id"] } : {}),
        ...(typeof check.manifest?.["version"] === "string" ? { version: check.manifest["version"] } : {}),
        entries: summaryOf(check.manifest),
        has_module: check.manifest !== undefined && moduleFilesOf(check.manifest).length > 0,
      };
      return json(result);
    };

    const installOp = async (input: Input, call: Call): Promise<string> => {
      const root = live();
      const folder = folderArg(input, "folder");
      const status = str(input, "status") || UiPluginStatus.Preview;
      if (status !== UiPluginStatus.Preview && status !== UiPluginStatus.Active) {
        throw new Error(`status is preview or active, not "${status}"`);
      }
      const failed = (problems: readonly string[], extra: Partial<UiPluginInstallResult> = {}): string =>
        json({ application: "failed", next_step: `fix the problems, call ${UI_PLUGIN_TOOLS.read} op validate, then install again`, problems, ...extra });
      if (inside(root, folder)) {
        return failed(["install from your own workspace folder, not from the live plugins folder"]);
      }
      const result = installPlugin(root, { folder }, { status, acceptRisk: asRisk(input["accept_risk"]), host });
      if (!result.ok) {
        return failed(result.problems, result.refusal === undefined ? {} : { refusal: result.refusal });
      }
      let documentVersion: number | undefined;
      const versions = ctx.get("versions");
      if (versions !== undefined) {
        const author = typeof call.extras?.conversationId === "string" ? call.extras.conversationId : null;
        try {
          const recorded = await versions.record("ui_plugin", result.id, { ...snapshotOf(result.folder) }, { author, source: "tool" });
          documentVersion = recorded.version ?? undefined;
        } catch (error) {
          console.warn(`ui plugin history could not record '${result.id}': ${reason(error)}`);
        }
      }
      const read = readPlugin(root, result.id, host);
      if (read.problems.length > 0) {
        return failed(read.problems, { plugin: result.id, version: result.version });
      }
      const next =
        status === UiPluginStatus.Preview
          ? `the app updates by itself; ask the person to look at the preview; when they approve, call ${UI_PLUGIN_TOOLS.write} op install again with status active`
          : `the app updates by itself; to turn it off call ${UI_PLUGIN_TOOLS.write} op disable`;
      const answer: UiPluginInstallResult = { application: "applied", next_step: next, plugin: result.id, version: result.version, ...(documentVersion === undefined ? {} : { document_version: documentVersion }) };
      return json(answer);
    };

    const listOp = async (): Promise<string> => {
      const items: UiPluginListItem[] = listPlugins(live(), host).map((read) => ({
        id: read.id,
        name: typeof read.manifest?.["name"] === "string" ? read.manifest["name"] : read.id,
        version: typeof read.manifest?.["version"] === "string" ? read.manifest["version"] : "",
        status: read.status,
        last_error: read.lastError,
        refusals: read.problems.map((message) => ({ path: read.folder, message })),
        entries: summaryOf(read.manifest),
        has_module: read.manifest !== undefined && read.manifest !== null && moduleFilesOf(read.manifest).length > 0,
        origin: PluginOrigin.User,
      }));
      return json({ items });
    };

    const disableOp = async (input: Input): Promise<string> => {
      const id = str(input, "id");
      try {
        setStatus(live(), id, UiPluginStatus.Disabled);
      } catch (error) {
        return json({ application: "failed", problems: [reason(error)] });
      }
      return json({ application: "applied", next_step: "applied; the app shows it at once", plugin: id });
    };

    const restoreOp = async (input: Input, call: Call): Promise<string> => {
      const id = str(input, "id");
      const version = Number(input["version"]);
      const failed = (message: string): string => json({ application: "failed", problems: [message] });
      const versions = ctx.get("versions");
      if (versions?.restore === undefined) {
        return failed("this host keeps no version history to restore from");
      }
      if (!Number.isInteger(version) || version < 1) {
        return failed("version is a whole number from 1");
      }
      try {
        const author = typeof call.extras?.conversationId === "string" ? call.extras.conversationId : null;
        const restored = await versions.restore("ui_plugin", id, version, { author, note: null });
        const read = readPlugin(live(), id, host);
        if (read.problems.length > 0) {
          return failed(read.problems.join("; "));
        }
        return json({ application: "applied", next_step: "applied; the app shows it at once", plugin: id, document_version: restored.version ?? undefined });
      } catch (error) {
        return failed(reason(error));
      }
    };

    /** One `op` of a tool: its handler, or an answer that names the valid ops. */
    const dispatch = (tool: string, ops: Readonly<Record<string, (input: Input, call: Call) => Promise<string>>>) => async (input: Input, call: Call): Promise<string> => {
      const op = str(input, "op");
      const run = Object.hasOwn(ops, op) ? ops[op] : undefined;
      if (run === undefined) {
        throw new Error(`${tool} needs \`op\`: ${Object.keys(ops).join(", ")}${op === "" ? "" : `, not "${op}"`}`);
      }
      return run(input, call);
    };

    ctx.tools.register(
      UI_PLUGIN_TOOLS.read,
      {
        description:
          "Read about UI plugins. `op`: `docs` (the contract, generated from the code that enforces it; call it before guessing a slot, kind, field, component or SDK member; topics `slots`, `api`, `components`, `slot:<id>`, `example:<id>`; an unknown topic answers with `available: ...`), " +
          "`list` (installed plugins with status, version, last error, refusals), `validate` (run the host's validator on a folder; a module is also built to module.js and typechecked in a child `bun`, 60 s; each problem is a sentence: fix it and call again until `ok` is true).",
        access: "read",
        inputSchema: {
          type: "object",
          properties: {
            op: { type: "string", enum: UI_PLUGIN_READ_OPS },
            topic: { type: "string", description: `op docs. One of: ${uiPluginDocTopics().slice(0, 3).join(", ")}, slot:<id>, example:<id>. Empty lists them.` },
            folder: { type: "string", description: "op validate. Absolute path of the plugin folder." },
          },
          required: ["op"],
        },
        handler: dispatch(UI_PLUGIN_TOOLS.read, { [UiPluginReadOp.Docs]: docsOp, [UiPluginReadOp.List]: listOp, [UiPluginReadOp.Validate]: validateOp }),
      },
      ctx,
    );

    ctx.tools.register(
      UI_PLUGIN_TOOLS.write,
      {
        description:
          "Change UI plugins. A person approves every call. `op`: `scaffold` (start a plugin in `workspace`: ui.plugin.json, CHANGELOG.md and the read-only sdk.d.ts and CONTRACT.md; `workspace` is a folder of yours, never the live plugins folder; refuses a folder that exists), " +
          "`install` (copy a validated folder into the live plugins folder as `preview` or `active`; `application` is `applied` only when the plugin is in effect, `failed` lists the problems and writes nothing; an incompatible plugin is refused unless `accept_risk` names this exact plugin, version and host), " +
          "`disable` (turn a plugin off, its files stay), `restore` (put an earlier version back as a new version, active), " +
          "`preview` (start the Vite dev server of a worktree and an isolated engine that mounts `folder`, and return the url; browser mode loads no UI modules; `action: \"stop\"` kills what it started).",
        access: "write",
        inputSchema: {
          type: "object",
          properties: {
            op: { type: "string", enum: UI_PLUGIN_WRITE_OPS },
            plugin_id: { type: "string", description: "op scaffold. Lowercase letters, digits, `-` and `_`; the folder name and the prefix of every entry id." },
            name: { type: "string", description: "op scaffold. The name the person sees." },
            template: { type: "string", enum: UI_SCAFFOLD_TEMPLATES, description: "op scaffold. `manifest` (default): data only, no code. `module`: a code module (src/index.tsx, built to module.js by ui_plugin_read op validate). `composer`: a working minimal replacement of the chat composer (slot chat.composer, contract 6, on api.composer)." },
            workspace: { type: "string", description: "op scaffold: absolute path of the folder to create the plugin folder in. op preview: absolute path of the worktree with apps/ and config/ (default: the current folder)." },
            folder: { type: "string", description: "op install: absolute path of the plugin folder (its name is the plugin id). op preview: absolute path of the plugin folder (with ui.plugin.json) to mount; not needed for stop." },
            status: { type: "string", enum: ["preview", "active"], description: "op install. `preview` (default) or `active`." },
            accept_risk: {
              type: "object",
              description: "op install. A person's override of the compatibility gate.",
              properties: { plugin: { type: "string" }, version: { type: "string" }, host: { type: "string" } },
              required: ["plugin", "version", "host"],
            },
            id: { type: "string", description: "op disable, restore. The plugin id." },
            version: { type: "integer", description: "op restore. The `ui_plugin` document version to put back." },
            target: { type: "string", enum: ["app"], description: "op preview. `app`: the app source in a worktree." },
            action: { type: "string", enum: ["start", "stop"], description: "op preview. `start` (default) or `stop` every preview this engine started." },
          },
          required: ["op"],
        },
        handler: dispatch(UI_PLUGIN_TOOLS.write, {
          [UiPluginWriteOp.Scaffold]: scaffoldOp,
          [UiPluginWriteOp.Install]: installOp,
          [UiPluginWriteOp.Disable]: disableOp,
          [UiPluginWriteOp.Restore]: restoreOp,
          [UiPluginWriteOp.Preview]: previewOp,
        }),
      },
      ctx,
    );
  },
});

