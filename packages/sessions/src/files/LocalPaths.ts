import { lstat, mkdir, readdir, realpath } from "node:fs/promises";
import type { Stats } from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { FileStoreError } from "./FileStore";
import { windowsPrivateNamespace } from "./LocalWindowsDacl";

const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(String((error as { code?: unknown })?.code));
function plain(path: string): string {
  if (process.platform !== "win32") return path;
  const slash = String.fromCharCode(92);
  const prefix = slash + slash + "?" + slash;
  if (path.startsWith(prefix + "UNC" + slash)) return slash + slash + path.slice(8);
  return path.startsWith(prefix) ? path.slice(4) : path;
}
const sameRootSpelling = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** Checked component walks. Never follow a link to create or locate a blob. */
export class LocalPaths {
  private readonly root: string;
  constructor(root: string) { this.root = resolve(plain(root)); }
  private refuse(): never { throw new FileStoreError("invalid_key", "local path is linked, aliased or outside its physical store root"); }
  private async rootInfo(create: boolean): Promise<Stats | null> {
    const parsed = parse(this.root);
    let path = parsed.root;
    for (const component of relative(parsed.root, this.root).split(sep).filter(Boolean)) {
      path = join(path, component);
      let info = await lstat(path).catch(error => { if (missing(error)) return null; throw error; });
      if (info === null && create) {
        await mkdir(path, { mode: 0o700 }).catch(error => { if ((error as { code?: string }).code !== "EEXIST") throw error; });
        info = await lstat(path);
      }
      if (info === null) return null;
      if (!info.isDirectory() || info.isSymbolicLink() || !sameRootSpelling(resolve(plain(await realpath(path))), resolve(path))) this.refuse();
    }
    return await lstat(this.root);
  }
  async directory(path: string, create = false): Promise<boolean> {
    const target = resolve(plain(path));
    const offset = relative(this.root, target);
    if (isAbsolute(offset) || offset === ".." || offset.startsWith(".." + sep)) this.refuse();
    const root = await this.rootInfo(create);
    if (root === null) return false;
    const physicalRoot = resolve(plain(await realpath(this.root)));
    let parent = this.root;
    for (const component of offset.split(sep).filter(Boolean)) {
      const next = join(parent, component);
      let info = await lstat(next).catch(error => { if (missing(error)) return null; throw error; });
      if (info === null && create) {
        await mkdir(next, { mode: 0o700 }).catch(error => { if ((error as { code?: string }).code !== "EEXIST") throw error; });
        info = await lstat(next);
      }
      if (info === null) return false;
      if (!(await readdir(parent)).includes(component) || !info.isDirectory() || info.isSymbolicLink() || info.dev !== root.dev || resolve(plain(await realpath(next))) !== join(physicalRoot, relative(this.root, next))) this.refuse();
      parent = next;
    }
    return true;
  }
  async file(path: string): Promise<Stats | null> {
    const target = resolve(plain(path));
    if (!(await this.directory(dirname(target)))) return null;
    const info = await lstat(target).catch(error => { if (missing(error)) return null; throw error; });
    if (info === null) return null;
    const physicalRoot = resolve(plain(await realpath(this.root)));
    if (!(await readdir(dirname(target))).includes(parse(target).base) || !info.isFile() || info.isSymbolicLink() || info.dev !== (await lstat(this.root)).dev || resolve(plain(await realpath(target))) !== join(physicalRoot, relative(this.root, target))) this.refuse();
    return info;
  }
  /** Enforce POSIX modes or a fresh, read-only Windows native DACL proof. */
  async privateNamespace(directories: readonly string[], file?: string, coordinator?: string): Promise<boolean> {
    if (process.platform === "win32") {
      try {
        if (!(await this.directory(this.root))) return false;
        for (const directory of directories) if (!(await this.directory(directory))) return false;
        const files = [file, coordinator].filter((path): path is string => path !== undefined);
        for (const path of files) if (await this.file(path) === null) return false;
        return await windowsPrivateNamespace(this.root, directories, files);
      } catch { return false; }
    }
    if (typeof process.getuid !== "function") return false;
    const uid = process.getuid();
    let child = this.root;
    for (;;) {
      const info = await lstat(child);
      if (!info.isDirectory() || info.isSymbolicLink()) return false;
      if (child === this.root && (info.uid !== uid || (info.mode & 0o022) !== 0)) return false;
      const parent = dirname(child);
      if (parent === child) break;
      const owner = await lstat(parent);
      if ((owner.mode & 0o022) !== 0 && !((owner.mode & 0o1000) !== 0 && info.uid === uid)) return false;
      child = parent;
    }
    for (const path of directories) {
      if (!(await this.directory(path))) return false;
      const info = await lstat(path);
      if (info.uid !== uid || (info.mode & 0o077) !== 0) return false;
    }
    if (file !== undefined) {
      const info = await this.file(file);
      if (info === null || info.uid !== uid || (info.mode & 0o077) !== 0) return false;
    }
    if (coordinator !== undefined) {
      const metadata = await this.file(coordinator);
      if (metadata === null || metadata.uid !== uid || (metadata.mode & 0o022) !== 0) return false;
    }
    return true;
  }
}
