import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { AiSkill } from "@agent-harness/agent";
import { assertNever } from "@agent-harness/core";
import { EXTERNAL_SKILL_ORIGINS, SkillOrigin } from "@agent-harness/core/SkillOrigin";
import type { HostSkills } from "./HostSkills";
import { hostSkills } from "./SkillsBindings";
import { ProjectContextKind, excludedProjectContextFiles } from "@agent-harness/protocol/ProjectContextKind";

import type { SessionBinding } from "./ProjectBinding";
import { repoPathOf } from "./ProjectBinding";
import type { GivenFolder } from "./Workspace";

export const CONTEXT_FILE_CANDIDATES = [
  "AGENTS.md",
  "AGENTS.override.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  ".claude/CLAUDE.md",
] as const;

export const CONTEXT_FILE_LIMITS = {
  fileBytes: 64 * 1024,
  totalBytes: 128 * 1024,
} as const;

export type DiscoveredContextFile = {
  readonly label: string;
  readonly path: string;
  readonly content: string;
  readonly truncated: boolean;
};

export type DiscoveredFolderSkill = {
  readonly name: string;
  readonly origin: SkillOrigin;
  readonly folder: string;
  readonly skill: AiSkill;
};

export type ProjectContextScan = {
  readonly roots: readonly { readonly label: string | null; readonly path: string }[];
  readonly contextFiles: readonly DiscoveredContextFile[];
  readonly skills: readonly DiscoveredFolderSkill[];
};

const EMPTY_SCAN: ProjectContextScan = { roots: [], contextFiles: [], skills: [] };

function realOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function foldersFromRepositoryRoot(from: string): string[] {
  const chain: string[] = [];
  for (let folder = resolve(from); ; folder = dirname(folder)) {
    chain.push(folder);
    if (existsSync(join(folder, ".git"))) {
      return chain.reverse();
    }
    if (dirname(folder) === folder) {
      return [chain[0]!];
    }
  }
}

function findCaseInsensitiveFile(dir: string, subPath: string): { readonly fullPath: string; readonly displayRel: string } | null {
  const parts = subPath.split("/");
  let current = dir;
  const matchedParts: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const wanted = parts[index]!.toLowerCase();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return null;
    }
    const isLast = index === parts.length - 1;
    const match = entries.find((entry) => entry.name.toLowerCase() === wanted && (isLast ? entry.isFile() || entry.isSymbolicLink() : entry.isDirectory() || entry.isSymbolicLink()));
    if (match === undefined) {
      return null;
    }
    const next = join(current, match.name);
    try {
      const stat = statSync(next);
      if (isLast ? !stat.isFile() : !stat.isDirectory()) {
        return null;
      }
    } catch {
      return null;
    }
    current = next;
    matchedParts.push(match.name);
  }
  return { fullPath: current, displayRel: matchedParts.join("/") };
}

function readUtf8Bounded(path: string, maxBytes: number): { readonly text: string; readonly truncated: boolean; readonly bytes: number } | null {
  try {
    const bytes = readFileSync(path);
    if (bytes.subarray(0, Math.min(bytes.length, 8192)).includes(0)) {
      return null;
    }
    if (bytes.length <= maxBytes) {
      return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), truncated: false, bytes: bytes.length };
    }
    const slice = bytes.subarray(0, maxBytes);
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(slice).replace(/\uFFFD+$/, "");
    return { text: decoded, truncated: true, bytes: slice.length };
  } catch {
    return null;
  }
}

function relativePosix(from: string, to: string): string {
  const rel = relative(from, to);
  if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    return basename(to);
  }
  return rel.replaceAll("\\", "/");
}

export type ScanInput = {
  readonly roots: readonly { readonly label?: string | null; readonly path: string }[];
  readonly redact?: (text: string) => string;
};

export function scanProjectContext(input: ScanInput, skillCapabilities: HostSkills = hostSkills): ProjectContextScan {
  if (input.roots.length === 0) {
    return EMPTY_SCAN;
  }
  const redact = input.redact ?? ((text: string) => text);
  const resolvedRoots: { readonly label: string | null; readonly path: string; readonly real: string }[] = [];
  const seenRoots = new Set<string>();
  for (const root of input.roots) {
    const real = realOf(root.path);
    if (real === null || seenRoots.has(real)) {
      continue;
    }
    seenRoots.add(real);
    resolvedRoots.push({ label: root.label ?? null, path: resolve(root.path), real });
  }
  if (resolvedRoots.length === 0) {
    return EMPTY_SCAN;
  }

  const multipleRoots = resolvedRoots.length > 1;
  const contextFiles: DiscoveredContextFile[] = [];
  const seenFiles = new Set<string>();
  let totalBytes = 0;

  for (const root of resolvedRoots) {
    const chain = foldersFromRepositoryRoot(root.path);
    const anchor = chain[0] ?? root.path;
    const prefix = multipleRoots ? `${root.label ?? (basename(root.path) || root.path)}/` : "";
    for (const dir of chain) {
      for (const candidate of CONTEXT_FILE_CANDIDATES) {
        if (totalBytes >= CONTEXT_FILE_LIMITS.totalBytes) {
          break;
        }
        const found = findCaseInsensitiveFile(dir, candidate);
        if (found === null) {
          continue;
        }
        const realFile = realOf(found.fullPath);
        if (realFile === null || seenFiles.has(realFile)) {
          continue;
        }
        seenFiles.add(realFile);
        const room = Math.min(CONTEXT_FILE_LIMITS.fileBytes, CONTEXT_FILE_LIMITS.totalBytes - totalBytes);
        const read = readUtf8Bounded(found.fullPath, room);
        if (read === null || read.text.trim() === "") {
          continue;
        }
        totalBytes += read.bytes;
        const rel = relativePosix(anchor, found.fullPath);
        const content = redact(read.text.trim());
        contextFiles.push({
          label: `${prefix}${rel}`,
          path: found.fullPath,
          content: read.truncated ? `${content}\n\n[... truncated at ${room} bytes]` : content,
          truncated: read.truncated,
        });
      }
    }
  }

  const skillRoots: { readonly dir: string; readonly origin: SkillOrigin }[] = [];
  const seenSkillDirs = new Set<string>();
  const pushSkillDir = (dir: string, origin: SkillOrigin): void => {
    const real = realOf(dir);
    if (real === null || seenSkillDirs.has(real)) {
      return;
    }
    try {
      if (!statSync(real).isDirectory()) return;
    } catch {
      return;
    }
    seenSkillDirs.add(real);
    skillRoots.push({ dir: resolve(dir), origin });
  };

  for (const root of resolvedRoots) {
    for (const dir of foldersFromRepositoryRoot(root.path).reverse()) {
      pushSkillDir(join(dir, ...skillCapabilities.projectSubdir), SkillOrigin.User);
    }
    for (const external of skillCapabilities.externalRoots({ project: root.path, nested: true, sources: EXTERNAL_SKILL_ORIGINS })) {
      pushSkillDir(external.dir, external.origin);
    }
  }

  const skills: DiscoveredFolderSkill[] = [];
  const seenSkillNames = new Set<string>();
  for (const skillRoot of skillRoots) {
    let folders: string[];
    try {
      folders = skillCapabilities.folders(skillRoot.dir);
    } catch {
      continue;
    }
    for (const folder of folders) {
      try {
        const { skill } = skillCapabilities.readFolder(folder);
        if (seenSkillNames.has(skill.name)) {
          continue;
        }
        seenSkillNames.add(skill.name);
        skills.push({ name: skill.name, origin: skillRoot.origin, folder, skill });
      } catch {
      }
    }
  }

  return {
    roots: resolvedRoots.map(({ label, path }) => ({ label, path })),
    contextFiles,
    skills,
  };
}

/** How long the scan of one set of roots is reused: the children of one delegate batch build within this time, a changed context file or skill shows after it. */
export const SCAN_CACHE_TTL_MS = 3000;
const SCAN_CACHE_MAX_ENTRIES = 32;

export type ScanCacheOptions = {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly scan?: (input: ScanInput, skillCapabilities: HostSkills) => ProjectContextScan;
};

/** A short-lived cache of whole scans keyed by the roots (label and path, in order); it never holds a scan for longer than the TTL. */
export function createScanCache(options: ScanCacheOptions = {}): (input: ScanInput, skillCapabilities?: HostSkills) => ProjectContextScan {
  const ttlMs = options.ttlMs ?? SCAN_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  const scan = options.scan ?? scanProjectContext;
  const entries = new Map<string, { readonly at: number; readonly value: ProjectContextScan }>();
  return (input, skillCapabilities = hostSkills) => {
    const at = now();
    const key = JSON.stringify(input.roots.map((root) => [root.label ?? null, root.path]));
    const hit = entries.get(key);
    if (hit !== undefined && at - hit.at < ttlMs) {
      return hit.value;
    }
    for (const [other, entry] of entries) {
      if (at - entry.at >= ttlMs) entries.delete(other);
    }
    if (entries.size >= SCAN_CACHE_MAX_ENTRIES) {
      entries.clear();
    }
    const value = scan(input, skillCapabilities);
    entries.set(key, { at, value });
    return value;
  };
}

/** The scan of a turn build: the children of one batch share it (same roots), so the directory walk is done once per TTL. */
export const scanProjectContextCached = createScanCache();

export function scanRootsForSession(input: {
  readonly project: SessionBinding | null;
  readonly folders: readonly GivenFolder[] | null;
  readonly workspace: string | null;
}): readonly { readonly label: string | null; readonly path: string }[] {
  if (input.project !== null) {
    if (input.project.repos.length > 0) {
      return input.project.repos.map((repo) => ({ label: repo.name, path: repoPathOf(repo) }));
    }
    return [{ label: input.project.name, path: input.project.folder }];
  }
  const roots: { readonly label: string | null; readonly path: string }[] = [];
  for (const folder of input.folders ?? []) {
    roots.push({ label: basename(folder.path) || folder.path, path: folder.path });
  }
  if (roots.length === 0 && input.workspace !== null && existsSync(input.workspace)) {
    roots.push({ label: null, path: input.workspace });
  }
  return roots;
}

export type ProjectContextSummaryView = {
  readonly contextFiles: readonly string[];
  readonly skills: readonly string[];
};

/** Apply the session selection without mutating the shared discovery cache or skill catalogue. */
export function selectProjectContext(scan: ProjectContextScan, labels: Readonly<Record<string, string>>): ProjectContextScan {
  const excluded = new Set(excludedProjectContextFiles(labels));
  return excluded.size === 0 ? scan : { ...scan, contextFiles: scan.contextFiles.filter((file) => !excluded.has(file.label)) };
}

export function summarizeProjectContext(scan: ProjectContextScan): ProjectContextSummaryView {
  return {
    contextFiles: scan.contextFiles.map((file) => file.label),
    skills: [...scan.skills.map((item) => item.name)].sort((a, b) => a.localeCompare(b)),
  };
}

export function renderProjectContextInstructions(files: readonly DiscoveredContextFile[]): string | null {
  if (files.length === 0) {
    return null;
  }
  const sections = files.map((file) => `## ${file.label}\n\n${file.content}`);
  return `# Project Context\n\nThe following project context files were loaded from the working folders:\n\n${sections.join("\n\n")}`;
}

export type ProjectContextItem = { readonly name: string; readonly path: string; readonly content: string; readonly truncated: boolean };

export function readProjectContextItem(input: ScanInput & { readonly kind: ProjectContextKind; readonly name: string }, skillCapabilities: HostSkills = hostSkills): ProjectContextItem | null {
  const scan = scanProjectContext(input, skillCapabilities);
  switch (input.kind) {
    case ProjectContextKind.ContextFile: {
      const file = scan.contextFiles.find((one) => one.label === input.name);
      return file === undefined ? null : { name: file.label, path: file.label, content: file.content, truncated: file.truncated };
    }
    case ProjectContextKind.Skill: {
      const found = scan.skills.find((one) => one.name === input.name);
      const read = found === undefined ? null : readUtf8Bounded(join(found.folder, "SKILL.md"), CONTEXT_FILE_LIMITS.fileBytes);
      if (found === undefined || read === null) {
        return null;
      }
      const redact = input.redact ?? ((text: string) => text);
      return { name: found.name, path: `${found.name}/SKILL.md`, content: redact(read.text), truncated: read.truncated };
    }
    default:
      return assertNever(input.kind, "project context kind");
  }
}

/** The value of a pure function of one scan, computed once per scan object: the children of one batch share the scan, so they share this too. */
export function memoByScan<T>(compute: (scan: ProjectContextScan) => T): (scan: ProjectContextScan) => T {
  const done = new WeakMap<ProjectContextScan, T>();
  return (scan) => {
    if (!done.has(scan)) done.set(scan, compute(scan));
    return done.get(scan) as T;
  };
}

/** One value read at most once per TTL (for a read that does not change within a batch, such as the system info). */
export function createTtlValue<T>(read: () => T, options: { readonly ttlMs?: number; readonly now?: () => number } = {}): () => T {
  const ttlMs = options.ttlMs ?? SCAN_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  let held: { readonly at: number; readonly value: T } | null = null;
  return () => {
    const at = now();
    if (held === null || at - held.at >= ttlMs) held = { at, value: read() };
    return held.value;
  };
}
