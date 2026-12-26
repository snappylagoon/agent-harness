import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { demoWorkspacePath } from "./Admin";


type Root = { name: string; path: string; kind: string; branch?: string | null };
type Node = { readonly name: string; readonly children?: readonly Node[] };

const dir = (name: string, ...children: Node[]): Node => ({ name, children });
const file = (name: string): Node => ({ name });

const LAYOUT: readonly Node[] = [
  dir("src", dir("components", file("Button.tsx"), file("Card.tsx")), dir("lib", file("format.ts")), file("App.tsx"), file("index.ts")),
  dir("docs", file("README.md"), file("design.md"), file("diagram.png"), file("dump.log")),
  dir(".tmp", file("cache.bin")),
  dir("locked", file("secret.txt")),
  file(".gitignore"),
  file("package.json"),
  file("README.md"),
];

const LOCKED = "locked";

export const DEMO_BINARY_FILE = "diagram.png";
export const DEMO_LARGE_FILE = "dump.log";
const LARGE_SIZE = 5_000_000;
const LARGE_LIMIT = 1_000_000;

export const DEMO_LOCKED_FOLDER = LOCKED;

const rootsOf = ({ root, repos }: DemoFolders): Root[] => [
  ...repos.map((repo) => ({ name: repo.name, path: repo.path, kind: "repo" })),
  ...(repos.some((repo) => split(repo.path).join("/").toLowerCase() === split(root).join("/").toLowerCase()) ? [] : [{ name: split(root).at(-1) ?? root, path: root, kind: "project" }]),
];

const split = (path: string): string[] => path.split(/[\\/]+/).filter((part) => part !== "");

const refused = (path: string) => fail("path_not_granted", `'${path}' is not inside a folder granted to this session or project`);

function locate(roots: readonly { path: string }[], path: string): { root: { path: string }; level: readonly Node[] | undefined; node: Node | undefined } {
  const wanted = split(path);
  const root = roots.find((candidate) => {
    const base = split(candidate.path);
    return base.length <= wanted.length && base.every((part, index) => part.toLowerCase() === wanted[index]!.toLowerCase());
  });
  if (root === undefined) {
    throw refused(path);
  }
  let level: readonly Node[] | undefined = LAYOUT;
  let node: Node | undefined;
  for (const part of wanted.slice(split(root.path).length)) {
    if (part.toLowerCase() === LOCKED || level === undefined) {
      throw refused(path);
    }
    node = level.find((one) => one.name === part);
    level = node?.children;
    if (node === undefined) {
      throw refused(path);
    }
  }
  return { root, level, node };
}

const FIND_DEFAULT_LIMIT = 30;
const FIND_MAX_LIMIT = 100;

type Found = { name: string; path: string; dir: string; kind: "file" | "folder"; root: string };

function entriesOf(root: { path: string }): Found[] {
  const sep = root.path.includes("\\") ? "\\" : "/";
  const base = root.path.replace(/[\\/]+$/, "");
  const out: Found[] = [];
  const walk = (level: readonly Node[], dirPath: string): void => {
    for (const node of level) {
      if (node.name === LOCKED) {
        continue;
      }
      const path = `${dirPath}${sep}${node.name}`;
      out.push({ name: node.name, path, dir: dirPath, kind: node.children === undefined ? "file" : "folder", root: root.path });
      walk(node.children ?? [], path);
    }
  };
  walk(LAYOUT, base);
  return out;
}

const matchRank = (item: Found, needle: string): number => {
  const name = item.name.toLowerCase();
  if (name.startsWith(needle)) {
    return 0;
  }
  return name.includes(needle) ? 1 : item.path.toLowerCase().includes(needle) ? 2 : 3;
};

type DemoFolders = { readonly root: string; readonly repos: readonly { name: string; path: string }[] };

export type DemoTaskFolder = { readonly name: string; readonly repos: readonly { name: string; path: string; branch: string | null }[] | null };

type Scope = { roots: Root[]; taskFolder?: { name: string; missing: boolean } };

export function createFileTree(
  foldersOf: (projectId: string) => DemoFolders,
  taskFolderOf: (sessionId: string) => DemoTaskFolder | undefined,
  transcriptProjectOf: (sessionId: string, turnId: string) => string | undefined,
): Script {
  const scopeOf = (params: Record<string, unknown>): Scope => {
    const projectId = params.projectId as string | undefined;
    const sessionId = params.sessionId as string | undefined;
    const folder = projectId === undefined || sessionId === undefined ? undefined : taskFolderOf(sessionId);
    if (folder !== undefined) {
      const roots = (folder.repos ?? []).map((repo) => ({ name: repo.name, path: repo.path, kind: "repo", branch: repo.branch }));
      return { roots, taskFolder: { name: folder.name, missing: folder.repos === null } };
    }
    return { roots: projectId === undefined ? [] : rootsOf(foldersOf(projectId)) };
  };
  return {
    "files.tree": (params) => {
      const { roots, taskFolder } = scopeOf(params);
      if (params.path === undefined) {
        return { roots, ...(taskFolder === undefined ? {} : { taskFolder }) };
      }
      const { root, level } = locate(roots, params.path);
      if (level === undefined) {
        throw refused(params.path);
      }
      const sep = root.path.includes("\\") ? "\\" : "/";
      const base = params.path.replace(/[\\/]+$/, "");
      const rank = (node: Node): number => (node.children === undefined ? 1 : 0);
      const entries = [...level]
        .sort((a, b) => rank(a) - rank(b) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
        .map((node) => ({ name: node.name, path: `${base}${sep}${node.name}`, kind: node.children === undefined ? "file" : "dir", ...(node.children === undefined ? { size: 120 } : {}) }));
      return { path: params.path, entries, truncated: false };
    },
    "files.find": (params) => {
      const needle = String(params.query ?? "").toLowerCase();
      const kind = params.kind as "file" | "folder" | undefined;
      const limit = Math.min(Math.max(Number(params.limit ?? FIND_DEFAULT_LIMIT), 1), FIND_MAX_LIMIT);
      const { roots } = scopeOf(params);
      const ranked = roots
        .flatMap(entriesOf)
        .filter((item) => kind === undefined || item.kind === kind)
        .map((item) => ({ item, rank: matchRank(item, needle) }))
        .filter((one) => one.rank < 3)
        .sort((a, b) => a.rank - b.rank || a.item.path.length - b.item.path.length || a.item.path.localeCompare(b.item.path));
      return { items: ranked.slice(0, limit).map((one) => one.item), truncated: ranked.length > limit };
    },
    "files.view": (params) => {
      const sessionId = params.sessionId as string | undefined;
      const turnId = params.turnId as string | undefined;
      let path = params.path as string;
      let { roots } = scopeOf(params);
      if (turnId !== undefined && sessionId !== undefined) {
        const projectId = transcriptProjectOf(sessionId, turnId);
        const workspace = demoWorkspacePath(sessionId);
        roots = projectId === undefined
          ? [{ name: "workspace", path: workspace, kind: "granted" }]
          : scopeOf({ sessionId, projectId }).roots;
        const cwd = roots[0]?.path;
        if (cwd !== undefined && !/^(?:[a-z]:)?[\\/]/i.test(path)) path = cwd + "/" + path;
      }
      const { node } = locate(roots, path);
      if (node === undefined || node.children !== undefined) {
        throw refused(params.path as string);
      }
      if (node.name === DEMO_BINARY_FILE) {
        throw fail(AiErrorCode.BinaryFile, `'${params.path as string}' is a binary file`);
      }
      if (node.name === DEMO_LARGE_FILE) {
        throw fail(AiErrorCode.FileTooLarge, `'${params.path as string}' is too large`, { size: LARGE_SIZE, maxBytes: LARGE_LIMIT });
      }
      const content = `// ${node.name}\n`;
      return { path, content, size: content.length, mtimeMs: 0, truncated: false, encoding: "utf8", bom: false, lineEnding: "lf" };
    },
  };
}
