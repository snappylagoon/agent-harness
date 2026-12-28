import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { WORKERS } from "@agent-harness/core/Workers";

import { ratchetProblems } from "./Ratchet";
import { ROOT, matchesOutside, sourceFiles } from "./SourceScan";

const CONTRACT = "see docs/BUNDLE_CONTRACT.md";

describe("files are found through the registry, not through import.meta.url", () => {
  test("every `new Worker(` is in a file that resolves its worker through the registry (@agent-harness/core/Workers)", () => {
    const stray = sourceFiles()
      .filter((file) => /\bnew Worker\(/.test(file.code) && !file.code.includes("@agent-harness/core/Workers") && !file.path.endsWith("core/src/Workers.ts"))
      .map((file) => file.path);
    expect(stray, `a worker is started without the registry: add it to WORKERS and use workerUrl(id, import.meta.url) (${CONTRACT})`).toEqual([]);
  }, 30_000);

  test("a file next to the source is not located with `new URL(\"./x\", import.meta.url)`", () => {
    const found = matchesOutside(/new URL\(\s*[`"']\.{1,2}\//g, ["core/src/Workers.ts"]);
    expect(ratchetProblems("bundleUrlLookup", found), `a bundle's import.meta.url is the executable: ship the file and find it with a registry or an env override (${CONTRACT})`).toEqual([]);
  });

  test("a file is not located with import.meta.dir or __dirname", () => {
    const found = matchesOutside(/\bimport\.meta\.dir(?:name)?\b|\b__dirname\b/g, []);
    expect(ratchetProblems("bundleDirLookup", found), `import.meta.dir is inside the executable in a bundle (${CONTRACT})`).toEqual([]);
  });
});

describe("every registered worker is shipped by the builds", () => {
  const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

  test("each worker's source file exists and its output name is unique", () => {
    for (const entry of WORKERS) {
      expect(() => read(entry.source), `${entry.id}: ${entry.source} is missing`).not.toThrow();
    }
    expect(new Set(WORKERS.map((entry) => entry.bundled)).size).toBe(WORKERS.length);
  });

  test("BuildSidecar.ts takes its worker list from the registry", () => {
    expect(read("scripts/BuildSidecar.ts")).toMatch(/import \{ WORKERS \} from "\.\.\/packages\/core\/src\/Workers"/);
  });

  test("every program build passes --registered-workers", () => {
    const builders = [
      ...new Bun.Glob("apps/*/package.json").scanSync({ cwd: ROOT }),
      ...new Bun.Glob("apps/*/scripts/*.ts").scanSync({ cwd: ROOT }),
      ...new Bun.Glob("scripts/*.ts").scanSync({ cwd: ROOT }),
    ]
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => path !== "scripts/BuildSidecar.ts" && path !== "scripts/BundledGrepProof.ts" && read(path).includes("BuildSidecar.ts"));
    expect(builders.length).toBeGreaterThan(3);
    expect(
      builders.filter((path) => !read(path).includes("--registered-workers")),
      `a build that runs BuildSidecar.ts without --registered-workers ships no worker: the grep search fails in the bundle (${CONTRACT})`,
    ).toEqual([]);
  });
});

describe("child processes start hidden on Windows", () => {
  const CALL = /(?<![.\w])(Bun\.spawn(?:Sync)?|spawn(?:Sync)?|execFile(?:Sync)?)\(/g;

  function callText(code: string, open: number): string | null {
    let depth = 0;
    for (let i = open; i < code.length; i += 1) {
      if (code[i] === "(") depth += 1;
      else if (code[i] === ")" && --depth === 0) {
        return /^\s*(?::|\{)/.test(code.slice(i + 1)) ? null : code.slice(open, i + 1);
      }
    }
    return null;
  }

  test("each spawn in packages/host/src, packages/agent/src, packages/plugin-projects/src (plugin) and packages/project-git/src (git) passes windowsHide", () => {
    const found: Record<string, number> = {};
    for (const file of sourceFiles()) {
      if (!["packages/host/src/", "packages/agent/src/", "packages/plugin-projects/src/", "plugins/projects/src/", "packages/project-git/src/"].some((root) => file.path.startsWith(root))) continue;
      for (const match of file.code.matchAll(CALL)) {
        const text = callText(file.code, match.index + match[0].length - 1);
        if (text !== null && !text.includes("windowsHide")) found[file.path] = (found[file.path] ?? 0) + 1;
      }
    }
    expect(ratchetProblems("spawnWindowsHide", found), `pass windowsHide: true (and a minimal env) to a child process (${CONTRACT})`).toEqual([]);
  });
});
