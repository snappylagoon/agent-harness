import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, parse, resolve } from "node:path";

import { holdsSecrets, insideAnyOf, posix, resolveReal } from "./FilePaths";
import { WorkspaceAccess } from "./Workspaces";
import type { WorkspaceFolder, WorkspaceFolders } from "./Workspaces";

/**
 * The folders a person gave the file tools besides each session's own, kept for every session.
 *
 * One store per file in a process (`workspaceFolderStore`): the tools read it on every call and the host changes it, so both hold the same
 * object and a change applies to the next tool call. It is a small JSON file (`{ "folders": [{ "path", "access" }] }`) written whole and
 * replaced in one step, so a crash leaves the old list or the new, never half of one.
 *
 * What may be added: an existing folder, by absolute path, that is not a drive root and does not hold secrets by its own name (`.ssh`,
 * `.aws`, `.git` ...). Its links are followed first, so the list names the real folder. A folder inside one already given is kept as its own
 * entry (it may have the other access).
 */

/** Why a folder was refused: the code goes to the person as it is. */
export class WorkspaceFolderRefused extends Error {
  constructor(
    readonly code: "not_absolute" | "not_a_folder" | "drive_root" | "secret_path" | "unknown_folder",
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceFolderRefused";
  }
}

/** The real folder a path names, or `WorkspaceFolderRefused`: absolute, existing, not a drive root, not a secrets folder. Links are followed. */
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

/** Folders read from a file's text; what is not shaped as a folder is left out, and an unreadable file is an empty list. */
function parsed(text: string): readonly WorkspaceFolder[] {
  try {
    const found = (JSON.parse(text) as { folders?: unknown }).folders;
    if (!Array.isArray(found)) {
      return [];
    }
    return found.flatMap((item): WorkspaceFolder[] => {
      const one = item as { path?: unknown; access?: unknown };
      return typeof one.path === "string" && isAbsolute(one.path) ? [{ path: one.path, access: isAccess(one.access) ? one.access : WorkspaceAccess.Ask }] : [];
    });
  } catch {
    return [];
  }
}

export class WorkspaceFolderStore {
  private folders: readonly WorkspaceFolder[];

  constructor(private readonly file: string) {
    this.folders = existsSync(file) ? parsed(readFileSync(file, "utf8")) : [];
  }

  /** The folders given now, as a function the tools call on each call. */
  readonly source: WorkspaceFolders = () => this.folders;

  list(): readonly WorkspaceFolder[] {
    return this.folders;
  }

  /** Give a folder (or change its access when it is given already). The folder as kept, links followed. */
  add(path: string, access: WorkspaceAccess): WorkspaceFolder {
    const real = validWorkspaceFolder(path);
    const kept: WorkspaceFolder = { path: real, access };
    this.save([...this.folders.filter((one) => !samePlace(one.path, real)), kept]);
    return kept;
  }

  /** Take a folder away. False when it was not given. */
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
    const text = JSON.stringify({ folders: next }, null, 2);
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, text, "utf8");
    replaced(temporary, this.file, text);
    this.folders = next;
  }
}

/**
 * `temporary` becomes `file` in one step. On Windows a rename onto a file that something has open for a moment (a virus scanner, the reader of the list) is refused
 * (`EPERM`, `EBUSY`): it is tried a few times, and when it still fails the file is written in place, which only a crash in the middle can leave half done.
 */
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

/** The same folder, whatever the case of its drive letter or its separators on Windows. */
export function samePlace(a: string, b: string): boolean {
  const key = (path: string): string => (process.platform === "win32" ? posix(path).toLowerCase() : posix(path));
  return key(a) === key(b);
}

const stores = new Map<string, WorkspaceFolderStore>();

/** The store of `file`: the same object for the same file, so the tools and the host see one list. */
export function workspaceFolderStore(file: string): WorkspaceFolderStore {
  const key = resolve(file);
  let store = stores.get(key);
  if (store === undefined) {
    store = new WorkspaceFolderStore(key);
    stores.set(key, store);
  }
  return store;
}

/** Whether a write tool's `path` argument is inside a folder given with full access: the call then needs no asking. */
export function inFullFolder(folders: readonly WorkspaceFolder[], path: unknown): boolean {
  return typeof path === "string" && insideAnyOf(folders.filter((folder) => folder.access === WorkspaceAccess.Full).map((folder) => folder.path), path);
}

