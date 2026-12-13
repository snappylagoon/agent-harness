// Prunes the full OpenRouter OpenAPI spec to the operations this product uses.
//   bun packages/openrouter/scripts/Prune.ts <full-openapi.json> [outDir] [fetchedAt]
// Deterministic: the same input gives the same bytes. `pruneSpec` and `sha256Hex` are pure so a guard test can recompute.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SPEC_SOURCE_URL = "https://openrouter.ai/openapi.json";
export const SPEC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "spec");
export const PRUNED_FILE = "openapi.pruned.json";
export const META_FILE = "openapi.pruned.meta.json";

type Json = Record<string, any>;

/** The kept operations: the ONE list. Their schema closure and the error schemas they reference are kept. */
export const KEPT_OPERATIONS: ReadonlyArray<readonly [path: string, method: string]> = [
  ["/chat/completions", "post"],
  ["/responses", "post"],
  ["/messages", "post"],
  ["/embeddings", "post"],
  ["/embeddings/models", "get"],
  ["/rerank", "post"],
  ["/rerank/models", "get"],
  ["/systemone", "post"],
  ["/api/alpha/decisions", "post"],
  ["/api/alpha/extractions", "post"],
  ["/models", "get"],
  ["/models/user", "get"],
  ["/model/{author}/{slug}", "get"],
  ["/models/{author}/{slug}/endpoints", "get"],
  ["/generation", "get"],
  ["/generation/content", "get"],
  ["/images", "post"],
  ["/images/jobs", "post"],
  ["/images/jobs/{jobId}", "get"],
  ["/images/models", "get"],
  ["/videos", "post"],
  ["/videos/{jobId}", "get"],
  ["/videos/{jobId}/content", "get"],
  ["/videos/models", "get"],
  ["/audio/speech", "post"],
  ["/audio/speech/models", "get"],
  ["/audio/transcriptions", "post"],
  ["/audio/transcriptions/models", "get"],
];

const REF = /^#\/components\/(schemas|parameters|responses)\/(.+)$/;

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Collects every component referenced from `roots`, following references transitively. */
export function collectRefs(
  spec: Json,
  roots: unknown[],
): { schemas: Set<string>; parameters: Set<string>; responses: Set<string> } {
  const keep = { schemas: new Set<string>(), parameters: new Set<string>(), responses: new Set<string>() };
  const walk = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    const ref = (x as Json).$ref;
    if (typeof ref === "string") {
      const m = REF.exec(ref);
      if (m) {
        const kind = m[1] as keyof typeof keep;
        if (!keep[kind].has(m[2]!)) {
          keep[kind].add(m[2]!);
          walk(spec.components[kind][m[2]!]);
        }
      }
      return;
    }
    for (const v of Object.values(x)) walk(v);
  };
  for (const r of roots) walk(r);
  return keep;
}

export function pruneSpec(fullSpec: Json): Json {
  const out: Json = {
    openapi: fullSpec.openapi,
    info: fullSpec.info,
    servers: fullSpec.servers,
    security: fullSpec.security,
    paths: {},
    components: { schemas: {}, parameters: {}, responses: {}, securitySchemes: fullSpec.components.securitySchemes },
  };
  const roots: unknown[] = [];
  for (const [p, m] of KEPT_OPERATIONS) {
    const item = fullSpec.paths[p];
    if (!item?.[m]) throw new Error(`the spec has no ${m.toUpperCase()} ${p}`);
    out.paths[p] ??= {};
    if (item.parameters) out.paths[p].parameters = item.parameters;
    out.paths[p][m] = item[m];
    roots.push(item[m], item.parameters);
  }
  const keep = collectRefs(fullSpec, roots);
  for (const kind of ["schemas", "parameters", "responses"] as const) {
    for (const n of [...keep[kind]].sort()) out.components[kind][n] = fullSpec.components[kind][n];
  }
  return out;
}

export function serializePruned(pruned: Json): string {
  return JSON.stringify(pruned, null, 1);
}

export function buildMeta(rawFull: Uint8Array, full: Json, prunedBody: string, pruned: Json, fetchedAt: string): Json {
  return {
    source: SPEC_SOURCE_URL,
    fetchedAt,
    sourceSha256: sha256Hex(rawFull),
    sourceBytes: rawFull.length,
    sourcePaths: Object.keys(full.paths).length,
    sourceSchemas: Object.keys(full.components.schemas).length,
    prunedSha256: sha256Hex(prunedBody),
    prunedBytes: Buffer.byteLength(prunedBody),
    prunedOperations: KEPT_OPERATIONS.map(([p, m]) => `${m.toUpperCase()} ${p}`),
    prunedSchemas: Object.keys(pruned.components.schemas).length,
  };
}

/** Prunes the raw full spec and writes the pruned file and its meta into `outDir`. */
export function writePruned(rawFull: Uint8Array, outDir: string, fetchedAt: string): Json {
  const full = JSON.parse(Buffer.from(rawFull).toString("utf8")) as Json;
  const pruned = pruneSpec(full);
  const body = serializePruned(pruned);
  const meta = buildMeta(rawFull, full, body, pruned, fetchedAt);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, PRUNED_FILE), body);
  writeFileSync(join(outDir, META_FILE), JSON.stringify(meta, null, 1));
  return meta;
}

if (import.meta.main) {
  const [input, outDir = SPEC_DIR, fetchedAt = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
  if (!input) {
    console.error("usage: bun packages/openrouter/scripts/Prune.ts <full-openapi.json> [outDir] [fetchedAt]");
    process.exit(2);
  }
  console.log(writePruned(readFileSync(input), outDir, fetchedAt));
}
