import { readFileSync } from "node:fs";
import { join } from "node:path";

export type PathRule = { pattern: string; ids: string[] };
export type PathMap = { fallback: string[]; rules: PathRule[] };
export type SelectReason = "mapped" | "none" | "fallback" | "capped" | "empty";
export type DiffSelection = { ids: string[]; unmapped: string[]; reason: SelectReason; capped: boolean };
export type RunGit = (args: string[]) => Promise<string>;

export const FULL_STEP_ID = "G00-full";
const MAP_FILE = join(import.meta.dir, "path-map.json");

function stringList(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || v === "")) throw new Error(`path-map.json: ${what} must be a list of non-empty strings`);
  return value as string[];
}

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

export async function changedPaths(base: string, runGit: RunGit): Promise<string[]> {
  if (base === "" || base.startsWith("-")) throw new Error(`--from-diff needs a git ref, got "${base}"`);
  const out = await runGit(["diff", "--name-only", `${base}...HEAD`]);
  return sortedUnique(out.split(/\r?\n/).map((l) => l.trim().replaceAll("\\", "/")).filter((l) => l !== ""));
}

export async function selectFromDiff(base: string, runGit: RunGit, map: PathMap, known?: readonly string[]): Promise<DiffSelection & { paths: string[] }> {
  const paths = await changedPaths(base, runGit);
  return { ...goldenIdsForPaths(paths, map, known), paths };
}
