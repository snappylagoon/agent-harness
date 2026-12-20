import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, parse, resolve } from "node:path";

import { holdsSecrets, insideAnyOf, posix, resolveReal } from "./FilePaths";
import { WorkspaceAccess } from "./Workspaces";
import type { WorkspaceFolder, WorkspaceFolders } from "./Workspaces";


export class WorkspaceFolderRefused extends Error {
  constructor(
    readonly code: "not_absolute" | "not_a_folder" | "drive_root" | "secret_path" | "unknown_folder",
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceFolderRefused";
  }
}

export function validWorkspaceFolder(path: string): string {
  if (!isAbsolute(path)) {
    throw new WorkspaceFolderRefused("not_absolute", `'${path}' is not an absolute path`);
  }
  const real = resolveReal(resolve(path));
  let folder = false;
  try {
    folder = statSync(real).isDirectory();
  } catch {
    folder = false;
  }
  if (!folder) {
    throw new WorkspaceFolderRefused("not_a_folder", `'${path}' is not a folder that exists`);
  }
  if (parse(real).root === real) {
    throw new WorkspaceFolderRefused("drive_root", `'${real}' is a whole drive: give a folder in it`);
  }
  if (holdsSecrets(`${posix(real)}/x`)) {
    throw new WorkspaceFolderRefused("secret_path", `'${real}' holds keys or credentials by its name and is never given to the tools`);
  }
  return real;
}

const isAccess = (value: unknown): value is WorkspaceAccess => value === WorkspaceAccess.Ask || value === WorkspaceAccess.Full;

function parsed(text: string): { readonly folders: readonly WorkspaceFolder[]; readonly cleaned: boolean } {
  try {
    const file = JSON.parse(text) as { folders?: unknown; library_cleaned?: unknown };
    const found = file.folders;
    const cleaned = file.library_cleaned === true;
    if (!Array.isArray(found)) {
      return { folders: [], cleaned };
    }
    const folders = found.flatMap((item): WorkspaceFolder[] => {
      const one = item as { path?: unknown; access?: unknown };
      return typeof one.path === "string" && isAbsolute(one.path) ? [{ path: one.path, access: isAccess(one.access) ? one.access : WorkspaceAccess.Ask }] : [];
    });
    return { folders, cleaned };
  } catch {
    return { folders: [], cleaned: false };
  }
}

export class WorkspaceFolderStore {
  private folders: readonly WorkspaceFolder[];
  private cleaned: boolean;

  constructor(private readonly file: string) {
    const read = existsSync(file) ? parsed(readFileSync(file, "utf8")) : { folders: [], cleaned: false };
    this.folders = read.folders;
    this.cleaned = read.cleaned;
  }

  get isCleaned(): boolean {
    return this.cleaned;
  }

  cleanup(isProjectRepo: (path: string) => boolean): readonly string[] {
    if (this.cleaned) {
      return [];
    }
    const removed = this.folders.filter((one) => one.access === WorkspaceAccess.Ask && isProjectRepo(one.path)).map((one) => one.path);
    this.cleaned = true;
    this.save(this.folders.filter((one) => !removed.includes(one.path)));
    return removed;
  }

  readonly source: WorkspaceFolders = () => this.folders;

  list(): readonly WorkspaceFolder[] {
    return this.folders;
  }

  add(path: string, access: WorkspaceAccess): WorkspaceFolder {
    const real = validWorkspaceFolder(path);
    const kept: WorkspaceFolder = { path: real, access };
    this.save([...this.folders.filter((one) => !samePlace(one.path, real)), kept]);
    return kept;
  }

  remove(path: string): boolean {
    const real = isAbsolute(path) ? resolveReal(resolve(path)) : path;
    const left = this.folders.filter((one) => !samePlace(one.path, real) && one.path !== path);
    if (left.length === this.folders.length) {
      return false;
    }
    this.save(left);
    return true;
  }

  private save(next: readonly WorkspaceFolder[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const text = JSON.stringify({ folders: next, ...(this.cleaned ? { library_cleaned: true } : {}) }, null, 2);
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, text, "utf8");
    replaced(temporary, this.file, text);
    this.folders = next;
  }
}

function replaced(temporary: string, file: string, text: string): void {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      renameSync(temporary, file);
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
  writeFileSync(file, text, "utf8");
  rmSync(temporary, { force: true });
}

export function samePlace(a: string, b: string): boolean {
  const key = (path: string): string => (process.platform === "win32" ? posix(path).toLowerCase() : posix(path));
  return key(a) === key(b);
}

const stores = new Map<string, WorkspaceFolderStore>();

export function workspaceFolderStore(file: string): WorkspaceFolderStore {
  const key = resolve(file);
  let store = stores.get(key);
  if (store === undefined) {
    store = new WorkspaceFolderStore(key);
    stores.set(key, store);
  }
  return store;
}

export function inFullFolder(folders: readonly WorkspaceFolder[], path: unknown): boolean {
  return typeof path === "string" && insideAnyOf(folders.filter((folder) => folder.access === WorkspaceAccess.Full).map((folder) => folder.path), path);
}

