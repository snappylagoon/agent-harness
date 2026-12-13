/**
 * `--from-diff`: the golden ids a change touches (docs/GOLDEN.md, "Running only what a diff touches").
 *
 * The map is data (scripts/golden/path-map.json): ordered rules `{ pattern, ids }` over repo-relative
 * posix paths. A path takes the ids of the FIRST rule it matches (specific rules go first); a rule with no ids marks a
 * path as covered by no golden test (docs). A path no rule matches adds the map's small fixed
 * `fallback`. The result is never the whole suite: when it would cover every known id, the fallback
 * is returned instead and `capped` is set. Pure: git is injected, so tests need no repository.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type PathRule = { pattern: string; ids: string[] };
export type PathMap = { fallback: string[]; rules: PathRule[] };
export type SelectReason = "mapped" | "none" | "fallback" | "capped" | "empty";
export type DiffSelection = { ids: string[]; unmapped: string[]; reason: SelectReason; capped: boolean };
export type RunGit = (args: string[]) => Promise<string>;

/** The full-suite step: never selectable from a diff. */
export const FULL_STEP_ID = "G00-full";
const MAP_FILE = join(import.meta.dir, "path-map.json");

function stringList(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || v === "")) throw new Error(`path-map.json: ${what} must be a list of non-empty strings`);
  return value as string[];
}

/** Reads and validates the map; a malformed file throws, it is never guessed at. */
export function loadPathMap(path: string = MAP_FILE): PathMap {
  const raw = JSON.parse(readFileSync(path, "utf-8")) as { fallback?: unknown; rules?: unknown };
  const fallback = stringList(raw.fallback, "fallback");
  if (fallback.length === 0) throw new Error("path-map.json: fallback must not be empty");
  if (!Array.isArray(raw.rules)) throw new Error("path-map.json: rules must be a list");
  const rules = raw.rules.map((r: { pattern?: unknown; ids?: unknown }, i: number) => {
    if (typeof r.pattern !== "string" || r.pattern === "") throw new Error(`path-map.json: rule ${i} needs a pattern`);
    return { pattern: r.pattern, ids: stringList(r.ids, `rule ${i} ids`) };
  });
  const ids = [...fallback, ...rules.flatMap((r) => r.ids)];
  if (ids.includes(FULL_STEP_ID)) throw new Error(`path-map.json: ${FULL_STEP_ID} (the full suite) must not be mapped`);
  return { fallback, rules };
}

function sortedUnique(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort();
}

/**
 * The ids for `paths`. With `known` (every selectable id), unknown ids are dropped and a selection that
 * would cover all of them falls back to the fixed set.
 */
export function goldenIdsForPaths(paths: readonly string[], map: PathMap, known?: readonly string[]): DiffSelection {
  const ids = new Set<string>();
  const unmapped: string[] = [];
  for (const path of paths.map((p) => p.replaceAll("\\", "/"))) {
    const hit = map.rules.find((r) => new Bun.Glob(r.pattern).match(path));
    if (!hit) unmapped.push(path);
    else for (const id of hit.ids) ids.add(id);
  }
  if (unmapped.length > 0) for (const id of map.fallback) ids.add(id);
  const selectable = known ? new Set(known.filter((id) => id !== FULL_STEP_ID)) : undefined;
  const keep = (list: Iterable<string>): string[] => sortedUnique([...list].filter((id) => id !== FULL_STEP_ID && (!selectable || selectable.has(id))));
  const picked = keep(ids);
  if (selectable && selectable.size > 0 && [...selectable].every((id) => picked.includes(id))) {
    return { ids: keep(map.fallback), unmapped, reason: "capped", capped: true };
  }
  const reason: SelectReason = paths.length === 0 ? "empty" : unmapped.length > 0 ? "fallback" : picked.length === 0 ? "none" : "mapped";
  return { ids: picked, unmapped: unmapped.sort(), reason, capped: false };
}

/** The repo-relative posix paths changed between `base` and HEAD (`git diff --name-only <base>...HEAD`). */
export async function changedPaths(base: string, runGit: RunGit): Promise<string[]> {
  if (base === "" || base.startsWith("-")) throw new Error(`--from-diff needs a git ref, got "${base}"`);
  const out = await runGit(["diff", "--name-only", `${base}...HEAD`]);
  return sortedUnique(out.split(/\r?\n/).map((l) => l.trim().replaceAll("\\", "/")).filter((l) => l !== ""));
}

export async function selectFromDiff(base: string, runGit: RunGit, map: PathMap, known?: readonly string[]): Promise<DiffSelection & { paths: string[] }> {
  const paths = await changedPaths(base, runGit);
  return { ...goldenIdsForPaths(paths, map, known), paths };
}
