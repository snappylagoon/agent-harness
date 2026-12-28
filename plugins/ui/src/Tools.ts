import { getUiBindings } from "./HostBindings";
import { isAbsolute, join, resolve } from "node:path";

import { definePlugin, PluginCapability } from "@agent-harness/plugin-sdk";
import type { UiPluginAcceptRisk, UiPluginInstallResult, UiPluginListItem, UiPluginValidateResult } from "@agent-harness/plugin-sdk";

import { buildAndCheckUiPluginFolder, spawnRunner, uiPluginEntriesSummary } from "./Check";
import type { IUiToolRun, UiToolRunResult, UiToolRunner } from "./Check";
import { uiPluginDocTopics, uiPluginDocs } from "./Docs";
import { previewHandler } from "./Preview";
import {
  UI_SCAFFOLD_CONTEXT_NOTE,
  UI_SCAFFOLD_TEMPLATES,
  isPathInside,
  isUiScaffoldTemplate,
  scaffoldChangelog,
  scaffoldManifest,
  scaffoldUiPlugin,
  validateUiPluginId,
  writeModuleScaffold,
  writeScaffoldContext,
} from "./Scaffold";
import { UI_PLUGINS_DIR_ENV, installPlugin, listPlugins, moduleFilesOf, readPlugin, setStatus, snapshotOf } from "./Store";
import type { IHostFacts } from "./Store";

export { scaffoldChangelog, scaffoldManifest, spawnRunner, writeModuleScaffold, writeScaffoldContext };
export type { IUiToolRun, UiToolRunResult, UiToolRunner };

type Input = Readonly<Record<string, unknown>>;
type Call = { readonly extras?: { readonly conversationId?: unknown } };

export interface IUiToolsOptions {
  readonly runner?: UiToolRunner;
  readonly directory?: string;
  readonly hostVersion?: string;
}

const FALLBACK_HOST_VERSION = "0.1.0";
const SCAFFOLD_TEMPLATE_ENUM: string[] = [...UI_SCAFFOLD_TEMPLATES];

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const str = (input: Input, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const json = (value: unknown): string => JSON.stringify(value, null, 2);

const asRisk = (value: unknown): UiPluginAcceptRisk | undefined => {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  return typeof record["plugin"] === "string" && typeof record["version"] === "string" && typeof record["host"] === "string" ? { plugin: record["plugin"], version: record["version"], host: record["host"] } : undefined;
};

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
    const host: IHostFacts = { hostContract: getUiBindings().UI_CONTRACT, hostVersion: options.hostVersion ?? process.env["AGENT_HARNESS_VERSION"] ?? FALLBACK_HOST_VERSION };
    const runner = options.runner ?? spawnRunner;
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
      const idProblem = validateUiPluginId(id);
      if (idProblem !== null) {
        throw new Error(idProblem);
      }
      if (name === "") {
        throw new Error("a plugin needs a name");
      }
      if (!isUiScaffoldTemplate(template)) {
        throw new Error(`template is ${UI_SCAFFOLD_TEMPLATES.map((each) => `"${each}"`).join(", ")}, not "${template}"`);
      }
      const workspace = folderArg(input, "workspace");
      let liveFolder: string | null = null;
      try {
        liveFolder = live();
      } catch {
      }
      const made = scaffoldUiPlugin({
        target: join(workspace, id),
        id,
        name,
        template,
        ...(liveFolder === null ? {} : { liveDirectories: [liveFolder] }),
        existingMessage: (target) => `"${target}" exists; choose another id or workspace, nothing is replaced`,
        liveDirectoryMessage: () => "the workspace is the live plugins folder (or holds it): work in a scratch folder and install from there",
      });
      if (made.template === "module" || made.template === "composer") {
        return `created ${made.folder}: ${getUiBindings().UI_PLUGIN_MANIFEST_FILE}, package.json, src/index.tsx, CHANGELOG.md, ${getUiBindings().UI_SDK_DECLARATION_FILE} and CONTRACT.md (${UI_SCAFFOLD_CONTEXT_NOTE}). Edit src/index.tsx, then call ${getUiBindings().UI_PLUGIN_TOOLS.read} op validate with folder "${made.folder}": it builds module.js and typechecks.`;
      }
      return `created ${made.folder}: ${getUiBindings().UI_PLUGIN_MANIFEST_FILE}, CHANGELOG.md, ${getUiBindings().UI_SDK_DECLARATION_FILE} and CONTRACT.md (${UI_SCAFFOLD_CONTEXT_NOTE}). Edit the manifest, then call ${getUiBindings().UI_PLUGIN_TOOLS.read} op validate with folder "${made.folder}".`;
    };

    const docsOp = async (input: Input): Promise<string> => uiPluginDocs(str(input, "topic"));

    const validateOp = async (input: Input): Promise<string> => {
      const folder = folderArg(input, "folder");
      const checked = await buildAndCheckUiPluginFolder(folder, {
        host,
        runner,
        ...(options.runner === undefined ? {} : { bun: "bun" }),
      });
      const result: UiPluginValidateResult = {
        ok: checked.ok,
        problems: [...checked.problems],
        ...(checked.refusal === undefined ? {} : { refusal: checked.refusal }),
        ...(checked.plugin === undefined ? {} : { plugin: checked.plugin }),
        ...(checked.version === undefined ? {} : { version: checked.version }),
        entries: checked.entries,
        has_module: checked.hasModule,
      };
      return json(result);
    };

    const installOp = async (input: Input, call: Call): Promise<string> => {
      const root = live();
      const folder = folderArg(input, "folder");
      const status = str(input, "status") || getUiBindings().UiPluginStatus.Preview;
      if (status !== getUiBindings().UiPluginStatus.Preview && status !== getUiBindings().UiPluginStatus.Active) {
        throw new Error(`status is preview or active, not "${status}"`);
      }
      const failed = (problems: readonly string[], extra: Partial<UiPluginInstallResult> = {}): string =>
        json({ application: "failed", next_step: `fix the problems, call ${getUiBindings().UI_PLUGIN_TOOLS.read} op validate, then install again`, problems, ...extra });
      if (isPathInside(root, folder)) {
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
        status === getUiBindings().UiPluginStatus.Preview
          ? `the app updates by itself; ask the person to look at the preview; when they approve, call ${getUiBindings().UI_PLUGIN_TOOLS.write} op install again with status active`
          : `the app updates by itself; to turn it off call ${getUiBindings().UI_PLUGIN_TOOLS.write} op disable`;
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
        entries: uiPluginEntriesSummary(read.manifest),
        has_module: read.manifest !== undefined && read.manifest !== null && moduleFilesOf(read.manifest).length > 0,
        origin: getUiBindings().PluginOrigin.User,
      }));
      return json({ items });
    };

    const disableOp = async (input: Input): Promise<string> => {
      const id = str(input, "id");
      try {
        setStatus(live(), id, getUiBindings().UiPluginStatus.Disabled);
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

    const dispatch = (tool: string, ops: Readonly<Record<string, (input: Input, call: Call) => Promise<string>>>) => async (input: Input, call: Call): Promise<string> => {
      const op = str(input, "op");
      const run = Object.hasOwn(ops, op) ? ops[op] : undefined;
      if (run === undefined) {
        throw new Error(`${tool} needs \`op\`: ${Object.keys(ops).join(", ")}${op === "" ? "" : `, not "${op}"`}`);
      }
      return run(input, call);
    };

    ctx.tools.register(
      getUiBindings().UI_PLUGIN_TOOLS.read,
      {
        description:
          "Read about UI plugins. `op`: `docs` (the contract, generated from the code that enforces it; call it before guessing a slot, kind, field, component or SDK member; topics `slots`, `api`, `components`, `slot:<id>`, `example:<id>`; an unknown topic answers with `available: ...`), " +
          "`list` (installed plugins with status, version, last error, refusals), `validate` (run the host's validator on a folder; a module is also built to module.js and typechecked in a child `bun`, 60 s; each problem is a sentence: fix it and call again until `ok` is true).",
        access: "read",
        inputSchema: {
          type: "object",
          properties: {
            op: { type: "string", enum: getUiBindings().UI_PLUGIN_READ_OPS },
            topic: { type: "string", description: `op docs. One of: ${uiPluginDocTopics().slice(0, 3).join(", ")}, slot:<id>, example:<id>. Empty lists them.` },
            folder: { type: "string", description: "op validate. Absolute path of the plugin folder." },
          },
          required: ["op"],
        },
        handler: dispatch(getUiBindings().UI_PLUGIN_TOOLS.read, { [getUiBindings().UiPluginReadOp.Docs]: docsOp, [getUiBindings().UiPluginReadOp.List]: listOp, [getUiBindings().UiPluginReadOp.Validate]: validateOp }),
      },
      ctx,
    );

    ctx.tools.register(
      getUiBindings().UI_PLUGIN_TOOLS.write,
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
            op: { type: "string", enum: getUiBindings().UI_PLUGIN_WRITE_OPS },
            plugin_id: { type: "string", description: "op scaffold. Lowercase letters, digits, `-` and `_`; the folder name and the prefix of every entry id." },
            name: { type: "string", description: "op scaffold. The name the person sees." },
            template: { type: "string", enum: SCAFFOLD_TEMPLATE_ENUM, description: "op scaffold. `manifest` (default): data only, no code. `module`: a code module (src/index.tsx, built to module.js by ui_plugin_read op validate). `composer`: a working minimal replacement of the chat composer (slot chat.composer, contract 6, on api.composer)." },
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
        handler: dispatch(getUiBindings().UI_PLUGIN_TOOLS.write, {
          [getUiBindings().UiPluginWriteOp.Scaffold]: scaffoldOp,
          [getUiBindings().UiPluginWriteOp.Install]: installOp,
          [getUiBindings().UiPluginWriteOp.Disable]: disableOp,
          [getUiBindings().UiPluginWriteOp.Restore]: restoreOp,
          [getUiBindings().UiPluginWriteOp.Preview]: previewOp,
        }),
      },
      ctx,
    );
  },
});
