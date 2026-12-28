import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";

import { isPublic, scanFile } from "../tests/guards/Imports";
import { ROOT } from "../tests/guards/SourceScan";
import { workspacePackages } from "./EnsureWorkspace";

export type DocsProblemKind = "link" | "path" | "import";
export type DocsProblem = { readonly file: string; readonly line: number; readonly kind: DocsProblemKind; readonly text: string };

const NAMES_OTHER_TREES = new Set(["docs/specs/CONSOLIDATION_PLAN.md", "docs/specs/MODEL_CATALOGUE_PLAN.md"]);
const EXAMPLE_PATHS = new Set(["SAFETY.md", "summary.md", "memory.ts", "reloader.ts", "proof.md", "report.md", "calibration.md"]);

const EXTENSIONS = [".ts", ".md", ".yaml", ".yml", ".json", ".feature", ".csv"];
const WORKSPACE_ROOTS = ["packages", "apps", "sdks", "plugins", "tooling"] as const;
const OTHER_TOP = ["docs", "tests", "examples", "scripts", "config"] as const;

type WorkspaceInfo = {
  readonly dirRel: string;
  readonly shortNames: readonly string[];
};

type DocsContext = {
  readonly root: string;
  readonly workspaces: readonly WorkspaceInfo[];
  readonly roots: ReadonlySet<string>;
  readonly shortNames: ReadonlySet<string>;
  readonly trackedNames: ReadonlySet<string>;
};

function workspaceInfos(root: string): readonly WorkspaceInfo[] {
  let packages: ReturnType<typeof workspacePackages>;
  try {
    packages = workspacePackages(root);
  } catch {
    return [];
  }
  const raw: { readonly dirRel: string; readonly logical: string; readonly folder: string }[] = [];
  for (const one of packages) {
    const dirAbs = resolve(one.dir);
    const dirRel = relative(root, dirAbs).replaceAll("\\", "/");
    if (dirRel === "" || dirRel === ".." || dirRel.startsWith("../") || isAbsolute(dirRel) || dirRel.startsWith("apps/")) {
      continue;
    }
    const folder = basename(dirAbs);
    const name = one.name;
    const logical = name.startsWith("@") && name.includes("/") ? name.slice(name.indexOf("/") + 1) : name;
    raw.push({ dirRel, logical, folder });
  }
  const logicalNames = new Set(raw.map((one) => one.logical));
  const folderCounts = new Map<string, number>();
  for (const one of raw) {
    folderCounts.set(one.folder, (folderCounts.get(one.folder) ?? 0) + 1);
  }
  return raw.map(({ dirRel, logical, folder }) => {
    // A folder alias (for example `agent` for `plugins/agent`) must not collide
    // with another workspace's package identity (`packages/agent`) or become
    // ambiguous when two workspaces share one folder name.
    const alias = folder !== logical && !logicalNames.has(folder) && (folderCounts.get(folder) ?? 0) === 1 ? [folder] : [];
    return { dirRel, shortNames: [...new Set([logical, ...alias].filter((value) => value.length > 0))] };
  });
}

function trackedFileNames(root: string): ReadonlySet<string> {
  const names = new Set<string>();
  try {
    const run = Bun.spawnSync(["git", "ls-files", "*.ts", "*.md", "*.yaml", "*.json", "*.feature"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    for (const line of run.stdout.toString().split("\n")) {
      const trimmed = line.trim();
      if (trimmed !== "") {
        names.add(basename(trimmed));
      }
    }
  } catch {
    // A non-git fixture has no tracked-name fallback.
  }
  return names;
}

function docsFiles(root: string): string[] {
  let files: string[] = [];
  try {
    files = readdirSync(join(root, "docs"))
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => `docs/${name}`);
  } catch {
    // A fixture without a docs folder still has its README, when present.
  }
  if (existsSync(join(root, "README.md"))) {
    files.push("README.md");
  }
  return files;
}

function contextFor(root: string): DocsContext {
  const rootAbs = resolve(root);
  const workspaces = workspaceInfos(rootAbs);
  const roots = new Set<string>([...WORKSPACE_ROOTS, ...OTHER_TOP]);
  for (const workspace of workspaces) {
    const [top] = workspace.dirRel.split("/");
    if (top !== undefined && top !== "") {
      roots.add(top);
    }
  }
  const shortNames = new Set<string>();
  for (const workspace of workspaces) {
    for (const shortName of workspace.shortNames) {
      shortNames.add(shortName);
    }
  }
  return { root: rootAbs, workspaces, roots, shortNames, trackedNames: trackedFileNames(rootAbs) };
}

const existsAt = (root: string, path: string): boolean => existsSync(join(root, normalize(path)));

function resolves(context: DocsContext, doc: string, path: string): boolean {
  const candidates = new Set<string>();
  candidates.add(path);
  candidates.add(join(dirname(doc), path).replaceAll("\\", "/"));
  for (const workspace of context.workspaces) {
    candidates.add(`${workspace.dirRel}/${path}`);
    candidates.add(`${workspace.dirRel}/src/${path}`);
  }
  for (const top of context.roots) {
    candidates.add(`${top}/${path}`);
  }
  for (const candidate of candidates) {
    if (existsAt(context.root, candidate)) {
      return true;
    }
  }
  const slash = path.indexOf("/");
  if (slash > 0) {
    const first = path.slice(0, slash);
    const rest = path.slice(slash + 1);
    if (context.shortNames.has(first)) {
      for (const workspace of context.workspaces) {
        if (!workspace.shortNames.includes(first)) {
          continue;
        }
        if (existsAt(context.root, `${workspace.dirRel}/${rest}`) || existsAt(context.root, `${workspace.dirRel}/src/${rest}`)) {
          return true;
        }
      }
    }
  }
  return false;
}

const lineOf = (text: string, index: number): number => text.slice(0, index).split("\n").length;

function linkProblems(context: DocsContext, doc: string, text: string, out: DocsProblem[]): void {
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = match[1]!.split("#")[0]!;
    if (target === "" || /^[a-z]+:/i.test(target)) {
      continue;
    }
    if (!existsAt(context.root, join(dirname(doc), target))) {
      out.push({ file: doc, line: lineOf(text, match.index), kind: "link", text: target });
    }
  }
}

function pathProblems(context: DocsContext, doc: string, text: string, out: DocsProblem[]): void {
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const raw = match[1]!.trim().replace(/(:\d+(-\d+)?)+$/, "").replace(/#.*$/, "");
    if (/[\s*<>{}$|()=,]|\.\.\.|^https?:|^\.\.?$|^@/.test(raw) || !EXTENSIONS.some((ext) => raw.endsWith(ext))) {
      continue;
    }
    const path = raw.replace(/^\.\//, "");
    if (NAMES_OTHER_TREES.has(doc) || EXAMPLE_PATHS.has(path)) {
      continue;
    }
    const known = path.includes("/")
      ? resolves(context, doc, path)
      : context.trackedNames.has(path) || existsAt(context.root, path) || existsAt(context.root, join(dirname(doc), path));
    if (!known && (path.includes("/") || path.endsWith(".ts") || path.endsWith(".md"))) {
      const first = path.split("/")[0]!;
      if (path.includes("/") && !context.roots.has(first) && !context.shortNames.has(first)) {
        continue;
      }
      out.push({ file: doc, line: lineOf(text, match.index), kind: "path", text: raw });
    }
  }
}

function importProblems(doc: string, text: string, out: DocsProblem[]): void {
  for (const ref of scanFile(doc, text)) {
    if (!isPublic(ref.target)) {
      out.push({ file: doc, line: lineOf(text, ref.index), kind: "import", text: ref.specifier });
    }
  }
}

export function checkDocs(root: string = ROOT): readonly DocsProblem[] {
  const context = contextFor(root);
  const problems: DocsProblem[] = [];
  for (const doc of docsFiles(context.root)) {
    const text = readFileSync(join(context.root, doc), "utf8");
    linkProblems(context, doc, text, problems);
    pathProblems(context, doc, text, problems);
    importProblems(doc, text, problems);
  }
  return problems;
}

if (import.meta.main) {
  const problems = checkDocs(ROOT);
  const files = docsFiles(resolve(ROOT)).length;
  if (problems.length === 0) {
    console.log(`docs:check: ${files} files, no problem`);
    process.exit(0);
  }
  const width = Math.max(...problems.map((p) => `${p.file}:${p.line}`.length));
  console.log(`${"where".padEnd(width)}  kind    what`);
  for (const p of problems) {
    console.log(`${`${p.file}:${p.line}`.padEnd(width)}  ${p.kind.padEnd(6)}  ${p.text}`);
  }
  const counts = Object.entries(Object.groupBy(problems, (p) => p.kind)).map(([kind, list]) => `${kind} ${list!.length}`);
  console.log(`\ndocs:check: ${problems.length} problems (${counts.join(", ")})`);
  process.exit(1);
}
