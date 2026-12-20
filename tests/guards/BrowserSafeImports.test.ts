import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { appFolders } from "./Imports";
import { ROOT } from "./SourceScan";


const APP = join(ROOT, "apps", appFolders().find((folder) => folder.endsWith("-app"))!, "src");
const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"];
const PACKAGE_IMPORT = new RegExp(`^@${HARNESS_NAME}/([a-z][a-z-]*)(?:/(.*))?$`);
const IMPORT = /^\s*(?:import(?!\s+type\b)[^"'`;]*?from\s*|export\s+(?!type\b)[^"'`;]*?from\s*|import\s*)["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;

function appFiles(): string[] {
  return [...new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: APP })].map((path) => join(APP, path));
}

function resolveSpecifier(from: string, specifier: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith(".")) {
    base = resolve(dirname(from), specifier);
  } else {
    const match = PACKAGE_IMPORT.exec(specifier);
    if (match !== null) {
      base = join(ROOT, "packages", match[1]!, "src", match[2] ?? "index");
    }
  }
  if (base === null) {
    return null;
  }
  for (const extension of ["", ...EXTENSIONS]) {
    const candidate = base + extension;
    if (/\.(ts|tsx)$/.test(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

test("nothing the app imports reaches a node: or bun: module at run time", () => {
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  for (const file of appFiles()) {
    parent.set(file, null);
    queue.push(file);
  }
  const offenders: string[] = [];
  while (queue.length > 0) {
    const file = queue.shift()!;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2]!;
      if (/^(node|bun):/.test(specifier)) {
        const chain: string[] = [];
        for (let at: string | null | undefined = file; at !== null && at !== undefined; at = parent.get(at)) {
          chain.unshift(at.slice(ROOT.length + 1).replaceAll("\\", "/"));
        }
        offenders.push(`${chain.join(" -> ")} imports ${specifier}`);
        continue;
      }
      const target = resolveSpecifier(file, specifier);
      if (target !== null && !parent.has(target)) {
        parent.set(target, file);
        queue.push(target);
      }
    }
  }
  expect(offenders).toEqual([]);
}, 90_000);
