import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { ROOT } from "./SourceScan";

// A query key holds one shape. A `useQuery` whose key is a `keys.` entry must cache what the host returned: a `queryFn` that maps, filters or reduces the result
// caches a view under a key another component reads as raw (the Folders chip crashed on repos it found with no `access`). Take the view with `select`, or
// with a pure function over `data`, and let a shared hook own a key two components read (`features/settings/FolderLists.ts`).

/** The text of `queryFn: ...` up to the comma that ends it, at depth 0. */
function queryFnText(call: string): string | null {
  const start = call.indexOf("queryFn:");
  if (start < 0) {
    return null;
  }
  let depth = 0;
  for (let at = start + "queryFn:".length; at < call.length; at++) {
    const char = call[at]!;
    if ("({[".includes(char)) {
      depth++;
    } else if (")}]".includes(char)) {
      depth--;
    }
    if (depth < 0 || (depth === 0 && char === ",")) {
      return call.slice(start, at);
    }
  }
  return call.slice(start);
}

/** The `useQuery(` and `useQueries(` calls of a source, each as its text up to the matching parenthesis. */
function queryCalls(code: string): string[] {
  const calls: string[] = [];
  for (const found of code.matchAll(/\buse(?:Query|Queries)\(/g)) {
    let depth = 1;
    let at = found.index! + found[0].length;
    for (; at < code.length && depth > 0; at++) {
      depth += code[at] === "(" ? 1 : code[at] === ")" ? -1 : 0;
    }
    calls.push(code.slice(found.index!, at));
  }
  return calls;
}

/** Why a `queryFn` of a keyed query is wrong, or null. */
export function shapeProblem(call: string): string | null {
  const fn = queryFnText(call);
  return fn !== null && /queryKey:\s*keys\./.test(call) && /\.(?:map|filter|reduce)\(/.test(fn) ? fn.replace(/\s+/g, " ").slice(0, 90) : null;
}

describe("a query caches what the host returned", () => {
  test.each<[string, string | null]>([
    ["useQuery({ queryKey: keys.a, queryFn: async () => (await c.list()).items.map((x) => x.id) })", "queryFn"],
    ["useQuery({ queryKey: keys.a, queryFn: async () => (await c.list()).items, select: (all) => all.map((x) => x.id) })", null],
    ["useQuery({ queryKey: [\"a\"], queryFn: async () => (await c.list()).items.map((x) => x.id) })", null],
  ])("the rule on %s", (call, problem) => {
    expect(shapeProblem(call)?.slice(0, 7) ?? null).toBe(problem);
  });

  test("no query of the app maps its result in the query function: use select", () => {
    const glob = new Bun.Glob("apps/*-app/src/**/*.{ts,tsx}");
    const problems = [...glob.scanSync({ cwd: ROOT })]
      .filter((path) => !path.replaceAll("\\", "/").includes("/components/ui/"))
      .flatMap((path) => queryCalls(readFileSync(join(ROOT, path), "utf8")).map((call) => [path, shapeProblem(call)] as const))
      .filter(([, problem]) => problem !== null)
      .map(([path, problem]) => `${path}: ${problem}: the key would hold a view, not the host's items: use \`select\``);
    expect(problems).toEqual([]);
  });
});
