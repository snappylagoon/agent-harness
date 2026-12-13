// Compares a fresh full spec with the vendored pruned one.
//   bun packages/openrouter/scripts/Drift.ts [path-or-url]
// Prints added, removed and changed schemas and operations. Exits 1 only when an operation we use is changed or gone.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { collectRefs, PRUNED_FILE, SPEC_DIR, SPEC_SOURCE_URL } from "./Prune.ts";
import { loadSpec } from "./UpdateSpec.ts";

type Json = Record<string, any>;
const hash = (o: unknown) => createHash("sha1").update(JSON.stringify(o)).digest("hex");

export function diffSpecs(vendored: Json, fresh: Json) {
  const ops: Array<[string, string]> = [];
  for (const [p, item] of Object.entries<Json>(vendored.paths))
    for (const [m, op] of Object.entries<any>(item)) if (op && typeof op === "object" && op.operationId) ops.push([p, m]);
  const missingOps: string[] = [];
  const roots: unknown[] = [];
  for (const [p, m] of ops) {
    const op = fresh.paths[p]?.[m];
    if (!op) missingOps.push(`${m} ${p}`);
    else roots.push(op, fresh.paths[p].parameters);
  }
  const keep = collectRefs(fresh, roots);
  const a = vendored.components.schemas as Json;
  const b: Json = {};
  for (const n of keep.schemas) b[n] = fresh.components.schemas[n];
  return {
    missingOps,
    opChanged: ops
      .filter(([p, m]) => fresh.paths[p]?.[m] && hash(fresh.paths[p][m]) !== hash(vendored.paths[p][m]))
      .map(([p, m]) => `${m} ${p}`),
    added: Object.keys(b).filter((n) => !(n in a)),
    removed: Object.keys(a).filter((n) => !(n in b)),
    changed: Object.keys(b).filter((n) => n in a && hash(a[n]) !== hash(b[n])),
  };
}

if (import.meta.main) {
  const input = process.argv[2] ?? SPEC_SOURCE_URL;
  console.log(`loading ${input}`);
  const fresh = JSON.parse(Buffer.from(await loadSpec(input)).toString("utf8"));
  const vendored = JSON.parse(readFileSync(join(SPEC_DIR, PRUNED_FILE), "utf8"));
  const report = diffSpecs(vendored, fresh);
  console.log(JSON.stringify(report, null, 1));
  process.exit(report.missingOps.length || report.opChanged.length ? 1 : 0);
}
