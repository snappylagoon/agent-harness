import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { UI_PLUGIN_MANIFEST_FILE } from "@agent-harness/protocol/wire";
import { uiSdkDeclarations } from "@agent-harness/ui-sdk/Declarations";
import { UI_SDK_DECLARATION_FILE, uiComposerTemplateDir, uiModuleTemplateDir } from "@agent-harness/ui-sdk/Template";

import { UI_DOC_TEMPLATES, uiScaffoldContract } from "./Docs";
import { UI_PLUGINS_DIR_ENV } from "./Store";

export type UiScaffoldTemplate = (typeof UI_DOC_TEMPLATES)[number];

export const UI_SCAFFOLD_TEMPLATES: readonly UiScaffoldTemplate[] = UI_DOC_TEMPLATES;
export const UI_PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
export const UI_PLUGIN_ID_MAX = 60;
export const UI_SCAFFOLD_CONTEXT_NOTE = `${UI_SDK_DECLARATION_FILE} (the SDK types) and CONTRACT.md (the slot's contract) are read only: read them, do not edit them`;

const json = (value: unknown): string => JSON.stringify(value, null, 2);

export const scaffoldChangelog = (name: string): string => `# ${name}\n\n## 0.1.0\n\n- First version.\n`;

export function derivedUiPluginName(id: string): string {
  const words = id.replace(/[-_]+/g, " ").trim();
  return words === "" ? id : `${words[0]!.toUpperCase()}${words.slice(1)}`;
}

export function validateUiPluginId(id: string): string | null {
  if (!UI_PLUGIN_ID_PATTERN.test(id) || id.length > UI_PLUGIN_ID_MAX) {
    return `"${id}" is not a plugin id: lowercase letters, digits, "-" and "_"`;
  }
  return null;
}

export function isUiScaffoldTemplate(value: string): value is UiScaffoldTemplate {
  return (UI_SCAFFOLD_TEMPLATES as readonly string[]).includes(value);
}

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

export function writeScaffoldContext(target: string, template: string): void {
  writeFileSync(join(target, UI_SDK_DECLARATION_FILE), uiSdkDeclarations());
  writeFileSync(join(target, "CONTRACT.md"), uiScaffoldContract(template));
}

export const isPathInside = (parent: string, child: string): boolean => {
  const path = relative(resolve(parent), resolve(child));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
};

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function listRelativeFiles(folder: string): string[] {
  const base = resolve(folder);
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else {
        files.push(relative(base, path).split(sep).join("/"));
      }
    }
  };
  walk(base);
  return files.sort();
}

export interface IScaffoldUiPluginInput {
  readonly target: string;
  readonly id?: string;
  readonly name?: string;
  readonly template?: string;
  readonly liveDirectories?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly existingMessage?: (target: string) => string;
  readonly liveDirectoryMessage?: (target: string, liveDir: string) => string;
}

export interface IScaffoldUiPluginResult {
  readonly folder: string;
  readonly id: string;
  readonly name: string;
  readonly template: UiScaffoldTemplate;
  readonly files: readonly string[];
}

export function scaffoldUiPlugin(input: IScaffoldUiPluginInput): IScaffoldUiPluginResult {
  const target = resolve(input.target);
  const folderName = basename(target);
  const id = (input.id ?? folderName).trim();
  const idProblem = validateUiPluginId(id);
  if (idProblem !== null) {
    throw new Error(idProblem);
  }
  if (id !== folderName) {
    throw new Error(`plugin id "${id}" must equal the target folder name "${folderName}"`);
  }
  const name = (input.name === undefined ? derivedUiPluginName(id) : input.name).trim();
  if (name === "") {
    throw new Error("a plugin needs a name");
  }
  const templateRaw = (input.template ?? "manifest").trim() || "manifest";
  if (!isUiScaffoldTemplate(templateRaw)) {
    throw new Error(`template is ${UI_SCAFFOLD_TEMPLATES.map((each) => `"${each}"`).join(", ")}, not "${templateRaw}"`);
  }
  const envLive = (input.env ?? process.env)[UI_PLUGINS_DIR_ENV]?.trim();
  const liveDirs = [...(input.liveDirectories ?? []), ...(envLive === undefined || envLive === "" ? [] : [envLive])].map((dir) => resolve(dir));
  const hitLive = liveDirs.find((liveDir) => isPathInside(liveDir, target) || isPathInside(target, liveDir));
  if (hitLive !== undefined) {
    throw new Error(
      input.liveDirectoryMessage?.(target, hitLive) ??
        "the target is inside the live plugins folder (or holds it): work in a scratch folder and install from there",
    );
  }
  const parent = dirname(target);
  if (!existsSync(parent) || !statSync(parent).isDirectory()) {
    throw new Error(`the parent folder "${parent}" does not exist: create the parent folder first`);
  }
  const taken = (): Error => new Error(input.existingMessage?.(target) ?? `"${target}" exists; choose another id or folder, nothing is replaced`);
  if (pathExists(target)) {
    throw taken();
  }
  const staging = mkdtempSync(join(parent, ".agh-ui-new-"));
  let claimed = false;
  try {
    if (templateRaw === "module" || templateRaw === "composer") {
      writeModuleScaffold(staging, id, name, templateRaw === "composer" ? uiComposerTemplateDir() : uiModuleTemplateDir());
      writeScaffoldContext(staging, templateRaw);
    } else {
      writeFileSync(join(staging, UI_PLUGIN_MANIFEST_FILE), `${json(scaffoldManifest(id, name))}\n`);
      writeFileSync(join(staging, "CHANGELOG.md"), scaffoldChangelog(name));
      writeScaffoldContext(staging, templateRaw);
    }
    if (process.platform !== "win32") {
      try {
        mkdirSync(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw taken();
        }
        throw error;
      }
      claimed = true;
    }
    try {
      renameSync(staging, target);
    } catch (error) {
      if (["ENOTEMPTY", "EEXIST", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) {
        throw taken();
      }
      throw error;
    }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    if (claimed) {
      try {
        rmdirSync(target);
      } catch {
      }
    }
    throw error;
  }
  return { folder: target, id, name, template: templateRaw, files: listRelativeFiles(target) };
}
