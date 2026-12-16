import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

import type { GitRunner } from "./Git";

export const WORKTREE_INCLUDE_FILE = ".worktreeinclude";
export const WORKTREE_INCLUDE_MAX_BYTES = 256 * 1024;
export const WORKTREE_INCLUDE_MAX_ENTRIES = 1000;
export const WORKTREE_COPY_MAX_BYTES = 2 * 1024 ** 3;
export const WORKTREE_COPY_MAX_FILES = 50000;

export interface IParsedInclude {
  readonly entries: string[];
  readonly warnings: string[];
}

export interface ICopyResult {
  readonly copied: string[];
  readonly warnings: string[];
}

export interface ICopyOptions {
  readonly maxBytes?: number;
  readonly maxFiles?: number;
  readonly platform?: NodeJS.Platform;
}

export interface ILinkResult {
  readonly linked: string[];
  readonly warnings: string[];
}

const GLOB = /[*?[\]]/;
const DRIVE = /^[a-zA-Z]:/;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Returns the clean literal path, or the reason it is refused. */
function literalPath(raw: string): { readonly path: string } | { readonly refused: string } {
  const text = raw.trim().replace(/\\/g, "/");
  if (GLOB.test(text)) return { refused: "globs are not allowed" };
  if (text.startsWith("!")) return { refused: "negation is not allowed" };
  if (text.startsWith("/") || DRIVE.test(text)) return { refused: "absolute paths are not allowed" };
  if (text.split("/").includes("..")) return { refused: "'..' is not allowed" };
  const path = text.replace(/\/+$/, "");
  if (path === "" || path === ".") return { refused: "empty path" };
  return { path };
}

export function parseWorktreeInclude(text: string): IParsedInclude {
  const entries: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const parsed = literalPath(trimmed);
    if ("refused" in parsed) {
      warnings.push(`${WORKTREE_INCLUDE_FILE}: line "${trimmed}" refused: ${parsed.refused}`);
      continue;
    }
    if (seen.has(parsed.path)) continue;
    if (entries.length >= WORKTREE_INCLUDE_MAX_ENTRIES) {
      warnings.push(`${WORKTREE_INCLUDE_FILE}: more than ${WORKTREE_INCLUDE_MAX_ENTRIES} entries, the rest are ignored`);
      break;
    }
    seen.add(parsed.path);
    entries.push(parsed.path);
  }
  return { entries, warnings };
}

function isIgnored(repoRoot: string, entry: string, git: GitRunner): boolean {
  try {
    git(["check-ignore", "-q", "--", entry], repoRoot);
    return true;
  } catch {
    return false;
  }
}

function insideRepo(repoRoot: string, abs: string): boolean {
  const root = realpathSync(repoRoot);
  const real = realpathSync(abs);
  return real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** Checks one entry. Returns a warning when the entry must be skipped. */
function checkEntry(repoRoot: string, entry: string, git: GitRunner): string | undefined {
  const abs = resolve(repoRoot, entry);
  if (!lstatOrNull(abs)) return `${entry}: does not exist`;
  const info = lstatSync(abs);
  if (info.isSymbolicLink()) return `${entry}: is a symlink, refused`;
  if (!insideRepo(repoRoot, abs)) return `${entry}: resolves outside the repository, refused`;
  if (!isIgnored(repoRoot, entry, git)) return `${entry}: is not gitignored, skipped`;
  return undefined;
}

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

class BudgetReached extends Error {}

interface IBudget {
  files: number;
  bytes: number;
  readonly maxFiles: number;
  readonly maxBytes: number;
}

function copyTree(src: string, dst: string, budget: IBudget, copied: string[], rel: string, warnings: string[]): void {
  const info = lstatSync(src);
  if (info.isSymbolicLink()) {
    warnings.push(`${rel}: symlink skipped`);
    return;
  }
  if (info.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const name of readdirSync(src)) copyTree(join(src, name), join(dst, name), budget, copied, `${rel}/${name}`, warnings);
    return;
  }
  if (!info.isFile()) return;
  if (budget.files + 1 > budget.maxFiles || budget.bytes + info.size > budget.maxBytes) throw new BudgetReached();
  mkdirSync(dirname(dst), { recursive: true });
  try {
    copyFileSync(src, dst, constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
    throw error;
  }
  budget.files += 1;
  budget.bytes += info.size;
  copied.push(rel);
}

export function copyWorktreeInclude(repoRoot: string, dest: string, git: GitRunner, options: ICopyOptions = {}): ICopyResult {
  const copied: string[] = [];
  const warnings: string[] = [];
  try {
    const file = join(repoRoot, WORKTREE_INCLUDE_FILE);
    const info = lstatOrNull(file);
    if (!info || !info.isFile()) return { copied, warnings };
    if (info.size > WORKTREE_INCLUDE_MAX_BYTES) {
      warnings.push(`${WORKTREE_INCLUDE_FILE}: larger than ${WORKTREE_INCLUDE_MAX_BYTES} bytes, nothing copied`);
      return { copied, warnings };
    }
    const parsed = parseWorktreeInclude(readFileSync(file, "utf8"));
    warnings.push(...parsed.warnings);
    const budget: IBudget = {
      files: 0,
      bytes: 0,
      maxFiles: options.maxFiles ?? WORKTREE_COPY_MAX_FILES,
      maxBytes: options.maxBytes ?? WORKTREE_COPY_MAX_BYTES,
    };
    for (const entry of parsed.entries) {
      try {
        const skip = checkEntry(repoRoot, entry, git);
        if (skip) {
          warnings.push(skip);
          continue;
        }
        copyTree(resolve(repoRoot, entry), resolve(dest, entry), budget, copied, entry, warnings);
      } catch (error) {
        if (error instanceof BudgetReached) {
          warnings.push(`copy budget reached after ${budget.files} files`);
          break;
        }
        warnings.push(`${entry}: ${message(error)}`);
      }
    }
  } catch (error) {
    warnings.push(`${WORKTREE_INCLUDE_FILE}: ${message(error)}`);
  }
  return { copied, warnings };
}

export function linkSharedDirectories(repoRoot: string, dest: string, dirs: readonly string[], git: GitRunner, options: { readonly platform?: NodeJS.Platform } = {}): ILinkResult {
  const linked: string[] = [];
  const warnings: string[] = [];
  const platform = options.platform ?? process.platform;
  const seen = new Set<string>();
  for (const raw of dirs) {
    try {
      const parsed = literalPath(raw);
      if ("refused" in parsed) {
        warnings.push(`shared directory "${raw}" refused: ${parsed.refused}`);
        continue;
      }
      const dir = parsed.path;
      if (seen.has(dir)) continue;
      seen.add(dir);
      const source = resolve(repoRoot, dir);
      const sourceInfo = lstatOrNull(source);
      if (!sourceInfo || !statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
        warnings.push(`${dir}: shared directory does not exist in the repository`);
        continue;
      }
      if (!insideRepo(repoRoot, source)) {
        warnings.push(`${dir}: resolves outside the repository, refused`);
        continue;
      }
      if (!isIgnored(repoRoot, dir, git)) {
        warnings.push(`${dir}: is not gitignored, skipped`);
        continue;
      }
      const link = resolve(dest, dir);
      if (lstatOrNull(link)) {
        warnings.push(`${dir}: already exists in the worktree, skipped`);
        continue;
      }
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(realpathSync(source), link, platform === "win32" ? "junction" : "dir");
      linked.push(dir);
    } catch (error) {
      warnings.push(`${raw}: ${message(error)}`);
    }
  }
  return { linked, warnings };
}
