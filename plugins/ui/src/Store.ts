import type { UiHostBindings, UiPluginStatus } from "@agent-harness/plugin-sdk";
import { getUiBindings } from "./HostBindings";
import type { Context } from "@agent-harness/plugin-sdk";
import { acceptsRisk, uiPluginStructureProblems, uiPluginUnmet, uiPluginUnmetMessages } from "./HostBindings";
import type { UiPluginAcceptRisk, UiPluginIncompatible, UiPluginUnmet } from "@agent-harness/plugin-sdk";
import { createHash, randomBytes } from "node:crypto";
import { type FSWatcher, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";


export const UI_PLUGINS_DIR_ENV = "AGENT_HARNESS_UI_PLUGINS_DIR";
export { SAFE_MODE_ENV } from "./HostBindings";
export const STATUS_FILE = ".status";

export const safeMode = (): boolean => process.env[getUiBindings().SAFE_MODE_ENV] === "1";

export const PLUGIN_LIMITS = { files: 200, fileBytes: 1_000_000, totalBytes: 5_000_000 } as const;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function followAlways(ctx: Context, directories: readonly string[], onChange: () => void, debounceMs = 150): void {
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = (): void => {
    clearTimeout(timer);
    timer = setTimeout(onChange, debounceMs);
  };
  for (const directory of directories) {
    try {
      watchers.push(watch(directory, { recursive: true }, fire));
    } catch {
      try {
        watchers.push(watch(directory, fire));
      } catch {
      }
    }
  }
  ctx.effect(() => () => {
    clearTimeout(timer);
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
  });
}


export interface IHostFacts {
  readonly hostContract: number;
  readonly hostVersion: string;
}

export interface IStatusFile {
  readonly status: UiPluginStatus;
  readonly acceptedRisk?: UiPluginAcceptRisk;
  readonly lastError?: string | null;
}

export function readStatus(folder: string): IStatusFile {
  try {
    const parsed = JSON.parse(readFileSync(join(folder, STATUS_FILE), "utf8")) as { status?: string; accepted_risk?: UiPluginAcceptRisk; last_error?: string | null };
    const known = Object.values(getUiBindings().UiPluginStatus) as string[];
    return {
      status: known.includes(parsed.status ?? "") ? (parsed.status as UiPluginStatus) : getUiBindings().UiPluginStatus.Failed,
      ...(parsed.accepted_risk === undefined ? {} : { acceptedRisk: parsed.accepted_risk }),
      lastError: parsed.last_error ?? null,
    };
  } catch {
    return { status: getUiBindings().UiPluginStatus.Active, lastError: null };
  }
}

function writeStatus(folder: string, file: IStatusFile): void {
  const body = { status: file.status, ...(file.acceptedRisk === undefined ? {} : { accepted_risk: file.acceptedRisk }), last_error: file.lastError ?? null };
  writeFileSync(join(folder, STATUS_FILE), `${JSON.stringify(body, null, 2)}\n`);
}

export function setStatus(root: string, id: string, status: UiPluginStatus, lastError: string | null = null): void {
  const folder = join(resolve(root), id);
  if (!existsSync(join(folder, getUiBindings().UI_PLUGIN_MANIFEST_FILE))) {
    throw new Error(`no installed plugin "${id}"`);
  }
  writeStatus(folder, { ...readStatus(folder), status, lastError });
}


export function readFolderFiles(folder: string): Record<string, string> {
  const base = resolve(folder);
  const files: Record<string, string> = {};
  let total = 0;
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = relative(base, path).split(sep).join("/");
      if (lstatSync(path).isSymbolicLink()) {
        throw new Error(`"${name}" is a symbolic link: a plugin holds real files only`);
      }
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.isFile() && name !== STATUS_FILE) {
        const size = statSync(path).size;
        total += size;
        if (size > PLUGIN_LIMITS.fileBytes || total > PLUGIN_LIMITS.totalBytes) {
          throw new Error(`"${name}" makes the plugin larger than ${PLUGIN_LIMITS.totalBytes} bytes (a file may hold ${PLUGIN_LIMITS.fileBytes})`);
        }
        if (Object.keys(files).length >= PLUGIN_LIMITS.files) {
          throw new Error(`a plugin holds at most ${PLUGIN_LIMITS.files} files`);
        }
        files[name] = readFileSync(path, "utf8");
      }
    }
  };
  walk(base);
  return files;
}

export function integrityOf(files: Readonly<Record<string, string>>): string {
  const hash = createHash("sha256");
  for (const name of Object.keys(files).sort()) {
    let text = files[name] ?? "";
    if (name === getUiBindings().UI_PLUGIN_MANIFEST_FILE) {
      try {
        const { integrity: _ignored, ...rest } = JSON.parse(text) as Record<string, unknown>;
        text = JSON.stringify(rest);
      } catch {
      }
    }
    hash.update(`${name}\0${text}\0`);
  }
  return `sha256:${hash.digest("hex")}`;
}

const parseManifest = (files: Readonly<Record<string, string>>): { manifest?: Record<string, unknown>; problem?: string } => {
  const text = files[getUiBindings().UI_PLUGIN_MANIFEST_FILE];
  if (text === undefined) {
    return { problem: `the folder has no ${getUiBindings().UI_PLUGIN_MANIFEST_FILE}` };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? { manifest: parsed as Record<string, unknown> } : { problem: `${getUiBindings().UI_PLUGIN_MANIFEST_FILE} is not an object` };
  } catch (error) {
    return { problem: `${getUiBindings().UI_PLUGIN_MANIFEST_FILE} is not valid JSON: ${reason(error)}` };
  }
};

const safeName = (name: string): boolean => name !== "" && !isAbsolute(name) && !name.includes("\\") && !name.split("/").some((part) => part === ".." || part === "" || part === ".") && name !== STATUS_FILE;

export function moduleFilesOf(manifest: Readonly<Record<string, unknown>>): { readonly id: string; readonly files: readonly string[] }[] {
  const entries = Array.isArray(manifest["entries"]) ? (manifest["entries"] as Record<string, unknown>[]) : [];
  return entries
    .filter((entry) => entry["kind"] === "module")
    .map((entry) => ({ id: String(entry["id"]), files: [entry["entry"], entry["css"]].filter((file): file is string => typeof file === "string") }));
}

function moduleFileProblems(manifest: Readonly<Record<string, unknown>>, files: Readonly<Record<string, string>>): string[] {
  return moduleFilesOf(manifest).flatMap(({ id, files: named }) =>
    named.flatMap((file) => {
      const text = files[file];
      if (text === undefined) {
        return [`entry "${id}": the module file "${file}" is not in the plugin folder`];
      }
      return Buffer.byteLength(text) > PLUGIN_LIMITS.fileBytes ? [`entry "${id}": the module file "${file}" is larger than ${PLUGIN_LIMITS.fileBytes} bytes`] : [];
    }),
  );
}

export const moduleHashOf = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);

export interface IFolderCheck {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly unmet: UiPluginUnmet | null;
  readonly manifest?: Record<string, unknown>;
  readonly files: Readonly<Record<string, string>>;
}

export interface IValidateOptions extends IHostFacts {
  readonly folderName?: string;
  readonly integrity?: boolean;
}

export function validateFolder(folder: string, options: IValidateOptions): IFolderCheck {
  let files: Record<string, string>;
  try {
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      return { ok: false, problems: [`"${folder}" is not a folder`], unmet: null, files: {} };
    }
    files = readFolderFiles(folder);
  } catch (error) {
    return { ok: false, problems: [reason(error)], unmet: null, files: {} };
  }
  return validateFiles(files, { ...options, folderName: options.folderName ?? basename(resolve(folder)) });
}

export function validateFiles(files: Readonly<Record<string, string>>, options: IValidateOptions & { readonly folderName: string }): IFolderCheck {
  const problems: string[] = [];
  for (const name of Object.keys(files)) {
    if (!safeName(name)) {
      problems.push(`"${name}" is not a path inside the plugin folder`);
    }
  }
  const { manifest, problem } = parseManifest(files);
  if (manifest === undefined) {
    return { ok: false, problems: [...problems, problem ?? "no manifest"], unmet: null, files };
  }
  problems.push(...uiPluginStructureProblems(manifest, options.folderName));
  if (options.integrity === true) {
    const held = manifest["integrity"];
    if (typeof held !== "string") {
      problems.push("integrity is missing: a plugin is installed through the installer");
    } else if (held !== integrityOf(files)) {
      problems.push("integrity does not match the files: the plugin was changed after it was installed");
    }
  }
  problems.push(...moduleFileProblems(manifest, files));
  const unmet = uiPluginUnmet(manifest, options);
  return { ok: problems.length === 0 && unmet === null, problems, unmet, manifest, files };
}

export function integrityOk(folder: string): { readonly ok: boolean; readonly message?: string } {
  try {
    const files = readFolderFiles(folder);
    const { manifest, problem } = parseManifest(files);
    if (manifest === undefined) {
      return { ok: false, message: problem ?? "no manifest" };
    }
    if (typeof manifest["integrity"] !== "string") {
      return { ok: false, message: "integrity is missing: the plugin was not installed through the installer" };
    }
    return manifest["integrity"] === integrityOf(files) ? { ok: true } : { ok: false, message: "integrity does not match the files: the plugin was changed after it was installed" };
  } catch (error) {
    return { ok: false, message: reason(error) };
  }
}


export interface IPluginRead {
  readonly id: string;
  readonly folder: string;
  readonly status: UiPluginStatus;
  readonly lastError: string | null;
  readonly manifest?: Record<string, unknown>;
  readonly problems: readonly string[];
}

export function readPlugin(root: string, id: string, host: IHostFacts): IPluginRead {
  const folder = join(resolve(root), id);
  const status = readStatus(folder);
  const check = validateFolder(folder, { ...host, folderName: id, integrity: true });
  const problems = [...check.problems, ...(check.unmet === null ? [] : uiPluginUnmetMessages(check.unmet))];
  const accepted = status.acceptedRisk;
  const version = check.manifest?.["version"];
  const covered = check.unmet !== null && typeof version === "string" && acceptsRisk(accepted, id, version, host.hostVersion);
  const left = covered ? check.problems : problems;
  return { id, folder, status: left.length > 0 && status.status !== getUiBindings().UiPluginStatus.Disabled ? getUiBindings().UiPluginStatus.Failed : status.status, lastError: left.length > 0 ? left.join("; ") : (status.lastError ?? null), ...(check.manifest === undefined ? {} : { manifest: check.manifest }), problems: left };
}

export function listPlugins(root: string, host: IHostFacts): IPluginRead[] {
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(resolve(root), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => readPlugin(root, entry.name, host))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}


export type InstallSource = { readonly folder: string } | { readonly files: Readonly<Record<string, string>> };

export interface IInstallOptions {
  readonly status: UiHostBindings["UiPluginStatus"]["Preview"] | UiHostBindings["UiPluginStatus"]["Active"];
  readonly acceptRisk?: UiPluginAcceptRisk | undefined;
  readonly host: IHostFacts;
}

export type InstallResult =
  | { readonly ok: true; readonly id: string; readonly version: string; readonly status: UiPluginStatus; readonly folder: string; readonly acceptedRisk?: UiPluginAcceptRisk }
  | { readonly ok: false; readonly problems: readonly string[]; readonly refusal?: UiPluginIncompatible };

function writeFiles(folder: string, files: Readonly<Record<string, string>>): void {
  for (const [name, text] of Object.entries(files)) {
    const path = join(folder, ...name.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

export function installPlugin(root: string, source: InstallSource, options: IInstallOptions): InstallResult {
  const scratch = mkdtempSync(join(tmpdir(), "ui-plugin-stage-"));
  try {
    let files: Record<string, string>;
    if ("files" in source) {
      files = { ...source.files };
    } else {
      files = readFolderFiles(source.folder);
    }
    const first = parseManifest(files);
    const id = typeof first.manifest?.["id"] === "string" ? first.manifest["id"] : "plugin";
    const folderName = "folder" in source ? basename(resolve(source.folder)) : id;
    const check = validateFiles(files, { ...options.host, folderName });
    if (check.problems.length > 0 || check.manifest === undefined) {
      return { ok: false, problems: check.problems };
    }
    const version = String(check.manifest["version"]);
    let acceptedRisk: UiPluginAcceptRisk | undefined;
    if (check.unmet !== null) {
      if (!acceptsRisk(options.acceptRisk, id, version, options.host.hostVersion)) {
        return { ok: false, problems: uiPluginUnmetMessages(check.unmet), refusal: { code: "incompatible", unmet: check.unmet } };
      }
      acceptedRisk = options.acceptRisk;
    }
    const staged = join(scratch, id);
    mkdirSync(staged, { recursive: true });
    const { integrity: _old, ...manifest } = check.manifest;
    const withoutIntegrity = { ...files, [getUiBindings().UI_PLUGIN_MANIFEST_FILE]: `${JSON.stringify(manifest, null, 2)}\n` };
    const sealed = { ...withoutIntegrity, [getUiBindings().UI_PLUGIN_MANIFEST_FILE]: `${JSON.stringify({ ...manifest, integrity: integrityOf(withoutIntegrity) }, null, 2)}\n` };
    writeFiles(staged, sealed);
    writeStatus(staged, { status: options.status, ...(acceptedRisk === undefined ? {} : { acceptedRisk }), lastError: null });
    const again = validateFolder(staged, { ...options.host, folderName: id, integrity: true });
    if (again.problems.length > 0) {
      return { ok: false, problems: again.problems.map((problem) => `the copy: ${problem}`) };
    }
    return { ok: true, ...swapIn(root, id, staged), id, version, status: options.status, ...(acceptedRisk === undefined ? {} : { acceptedRisk }) };
  } catch (error) {
    return { ok: false, problems: [reason(error)] };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function swapIn(root: string, id: string, staged: string): { folder: string } {
  const base = resolve(root);
  mkdirSync(base, { recursive: true });
  const target = join(base, id);
  const tag = randomBytes(4).toString("hex");
  const incoming = join(base, `.incoming-${id}-${tag}`);
  const previous = join(base, `.previous-${id}-${tag}`);
  cpSync(staged, incoming, { recursive: true });
  const held = existsSync(target);
  try {
    if (held) {
      renameSync(target, previous);
    }
    renameSync(incoming, target);
  } catch (error) {
    rmSync(incoming, { recursive: true, force: true });
    if (held && !existsSync(target) && existsSync(previous)) {
      renameSync(previous, target);
    }
    throw error;
  }
  rmSync(previous, { recursive: true, force: true });
  return { folder: target };
}


export interface IPluginSnapshot {
  readonly manifest: Record<string, unknown>;
  readonly files: Record<string, string>;
  readonly status: UiPluginStatus;
  readonly accepted_risk?: UiPluginAcceptRisk;
}

export function snapshotOf(folder: string): IPluginSnapshot {
  const read = readFolderFiles(folder);
  const { manifest: sealed, problem } = parseManifest(read);
  if (sealed === undefined) {
    throw new Error(problem ?? "no manifest");
  }
  const { integrity: _sealed, ...manifest } = sealed;
  const files = { ...read, [getUiBindings().UI_PLUGIN_MANIFEST_FILE]: `${JSON.stringify(manifest, null, 2)}\n` };
  const file = readStatus(folder);
  return { manifest, files, status: file.status, ...(file.acceptedRisk === undefined ? {} : { accepted_risk: file.acceptedRisk }) };
}

const asSnapshot = (content: Readonly<Record<string, unknown>>): IPluginSnapshot => {
  const files = content["files"];
  if (typeof files !== "object" || files === null || Array.isArray(files) || !Object.values(files).every((text) => typeof text === "string")) {
    throw new Error("the version holds no files");
  }
  return content as unknown as IPluginSnapshot;
};

export function restoreSnapshot(root: string, content: Readonly<Record<string, unknown>>, host: IHostFacts, status: UiHostBindings["UiPluginStatus"]["Preview"] | UiHostBindings["UiPluginStatus"]["Active"] = getUiBindings().UiPluginStatus.Active): InstallResult {
  const snapshot = asSnapshot(content);
  return installPlugin(root, { files: snapshot.files }, { status, acceptRisk: snapshot.accepted_risk, host });
}

