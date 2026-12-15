import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

// `files.tree` in the demo world: one level of an invented folder under the project's own root and under each of its repos, as the host serves it (the project root first, then the repos, with no `path`,
// else the entries of a folder, folders first). No disk is read. Every root shows the same small project; the `locked` folder is refused
// `path_not_granted`, so the explorer's failure row can be seen. A session has no granted folders here, so its roots are empty.

type Node = { readonly name: string; readonly children?: readonly Node[] };

const dir = (name: string, ...children: Node[]): Node => ({ name, children });
const file = (name: string): Node => ({ name });

const LAYOUT: readonly Node[] = [
  dir("src", dir("components", file("Button.tsx"), file("Card.tsx")), dir("lib", file("format.ts")), file("App.tsx"), file("index.ts")),
  dir("docs", file("README.md"), file("design.md")),
  dir(".tmp", file("cache.bin")),
  dir("locked", file("secret.txt")),
  file(".gitignore"),
  file("package.json"),
  file("README.md"),
];

const LOCKED = "locked";

export const DEMO_LOCKED_FOLDER = LOCKED;

const rootsOf = ({ root, repos }: DemoFolders): { name: string; path: string; kind: string }[] => [
  { name: split(root).at(-1) ?? root, path: root, kind: "project" },
  ...repos.filter((repo) => split(repo.path).join("/").toLowerCase() !== split(root).join("/").toLowerCase()).map((repo) => ({ name: repo.name, path: repo.path, kind: "repo" })),
];

const split = (path: string): string[] => path.split(/[\\/]+/).filter((part) => part !== "");

type DemoFolders = { readonly root: string; readonly repos: readonly { name: string; path: string }[] };

/** The demo `files.tree`; `foldersOf` gives the root folder and the repos of a project (id or slug). */
export function createFileTree(foldersOf: (projectId: string) => DemoFolders): Script {
  return {
    "files.tree": (params) => {
      const projectId = params.projectId as string | undefined;
      const roots = projectId === undefined ? [] : rootsOf(foldersOf(projectId));
      if (params.path === undefined) {
        return { roots };
      }
      const wanted = split(params.path);
      const root = roots.find((candidate) => {
        const base = split(candidate.path);
        return base.length <= wanted.length && base.every((part, index) => part.toLowerCase() === wanted[index]!.toLowerCase());
      });
      if (root === undefined) {
        throw fail("path_not_granted", `'${params.path}' is not inside a folder granted to this session or project`);
      }
      let level: readonly Node[] | undefined = LAYOUT;
      for (const part of wanted.slice(split(root.path).length)) {
        if (part.toLowerCase() === LOCKED) {
          throw fail("path_not_granted", `'${params.path}' is not inside a folder granted to this session or project`);
        }
        level = level.find((node) => node.name === part)?.children;
        if (level === undefined) {
          throw fail("path_not_granted", `'${params.path}' is not inside a folder granted to this session or project`);
        }
      }
      const sep = root.path.includes("\\") ? "\\" : "/";
      const base = params.path.replace(/[\\/]+$/, "");
      const rank = (node: Node): number => (node.children === undefined ? 1 : 0);
      const entries = [...level]
        .sort((a, b) => rank(a) - rank(b) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
        .map((node) => ({ name: node.name, path: `${base}${sep}${node.name}`, kind: node.children === undefined ? "file" : "dir", ...(node.children === undefined ? { size: 120 } : {}) }));
      return { path: params.path, entries, truncated: false };
    },
  };
}
