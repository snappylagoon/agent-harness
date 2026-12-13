// `bun run docs:check`: what the documentation says that is no longer true of the repository.
//
//   (a) a markdown link, or a backticked repository path, that names a file that does not exist;
//   (b) a code block that imports a `@agent-harness/*` path that is not a public entry (docs/PUBLIC_API.md).
//
// It scans docs/*.md and README.md. docs/specs/investigations/ (dated reports) and docs/specs/references, docs/specs/research are not scanned.
// It prints a table of the problems and exits non-zero when there is one.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";

import { isPublic, scanFile } from "../tests/guards/Imports";
import { ROOT } from "../tests/guards/SourceScan";

type Problem = { readonly file: string; readonly line: number; readonly kind: string; readonly text: string };

// Docs that name paths that are not (or no longer) in this tree on purpose: the Python tree being ported, and the records of what was
// cut or replaced. And paths a doc names as examples of output, or of scripts since removed (RELOAD.md).
const NAMES_OTHER_TREES = new Set(["docs/specs/PORTING.md", "docs/specs/CONSOLIDATION_PLAN.md", "docs/specs/MODEL_CATALOGUE_PLAN.md"]);
const EXAMPLE_PATHS = new Set(["SAFETY.md", "summary.md", "memory.ts", "reloader.ts", "proof.md", "report.md", "calibration.md"]);

const EXTENSIONS = [".ts", ".md", ".yaml", ".yml", ".json", ".feature", ".csv"];
const TOP = ["packages/", "apps/", "docs/", "tests/", "examples/", "scripts/", "config/"];

const docs = (): string[] => [
  ...readdirSync(join(ROOT, "docs"))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => `docs/${name}`),
  "README.md",
];

const packageFolders = readdirSync(join(ROOT, "packages"));
const trackedNames = new Set(
  Bun.spawnSync(["git", "ls-files", "*.ts", "*.md", "*.yaml", "*.json", "*.feature"], { cwd: ROOT, stdout: "pipe" })
    .stdout.toString()
    .split("\n")
    .map((line) => basename(line.trim())),
);

const exists = (path: string): boolean => existsSync(join(ROOT, path));

/** Whether a path written in a doc names a file: from the root, from the doc, under packages/, or under a package or its src. */
function resolves(doc: string, path: string): boolean {
  const bases = ["", dirname(doc), "packages", ...packageFolders.flatMap((pkg) => [`packages/${pkg}`, `packages/${pkg}/src`])];
  const [first, ...rest] = path.split("/");
  const short = packageFolders.includes(first!) ? exists(`packages/${first}/src/${rest.join("/")}`) : false;
  return short || bases.some((base) => exists(normalize(join(base, path)).replaceAll("\\", "/")));
}

const lineOf = (text: string, index: number): number => text.slice(0, index).split("\n").length;

function linkProblems(doc: string, text: string, out: Problem[]): void {
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = match[1]!.split("#")[0]!;
    if (target === "" || /^[a-z]+:/i.test(target)) {
      continue;
    }
    if (!exists(normalize(join(dirname(doc), target)).replaceAll("\\", "/"))) {
      out.push({ file: doc, line: lineOf(text, match.index), kind: "link", text: target });
    }
  }
}

function pathProblems(doc: string, text: string, out: Problem[]): void {
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    // `path:12`, `path:12-30`, `path#anchor`
    const raw = match[1]!.trim().replace(/(:\d+(-\d+)?)+$/, "").replace(/#.*$/, "");
    if (/[\s*<>{}$|()=,]|\.\.\.|^https?:|^\.\.?$|^@/.test(raw) || !EXTENSIONS.some((ext) => raw.endsWith(ext))) {
      continue;
    }
    const path = raw.replace(/^\.\//, "");
    if (NAMES_OTHER_TREES.has(doc) || EXAMPLE_PATHS.has(path)) {
      continue;
    }
    const known = path.includes("/") ? resolves(doc, path) : trackedNames.has(path) || exists(path) || exists(join(dirname(doc), path));
    if (!known && (path.includes("/") || path.endsWith(".ts") || path.endsWith(".md"))) {
      if (path.includes("/") && !TOP.some((top) => path.startsWith(top)) && !packageFolders.includes(path.split("/")[0]!)) {
        continue; // a path inside some other project (an example, a user's folder)
      }
      out.push({ file: doc, line: lineOf(text, match.index), kind: "path", text: raw });
    }
  }
}

function importProblems(doc: string, text: string, out: Problem[]): void {
  for (const ref of scanFile(doc, text)) {
    if (!isPublic(ref.target)) {
      out.push({ file: doc, line: lineOf(text, ref.index), kind: "import", text: ref.specifier });
    }
  }
}

const problems: Problem[] = [];
for (const doc of docs()) {
  const text = readFileSync(join(ROOT, doc), "utf8");
  linkProblems(doc, text, problems);
  pathProblems(doc, text, problems);
  importProblems(doc, text, problems);
}

if (problems.length === 0) {
  console.log(`docs:check: ${docs().length} files, no problem`);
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
