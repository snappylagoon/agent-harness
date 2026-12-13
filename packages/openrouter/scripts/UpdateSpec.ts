// Refreshes the vendored spec: bun packages/openrouter/scripts/UpdateSpec.ts <path-or-url>
// Reads (or fetches, with a timeout) the full OpenRouter spec, prunes it, writes spec/ and its meta.
import { readFileSync } from "node:fs";
import { SPEC_DIR, SPEC_SOURCE_URL, writePruned } from "./Prune.ts";

const FETCH_TIMEOUT_MS = 60_000;

export async function loadSpec(input: string): Promise<Uint8Array> {
  if (!/^https?:\/\//.test(input)) return readFileSync(input);
  const res = await fetch(input, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`STALE: fetching ${input} answered ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

if (import.meta.main) {
  const input = process.argv[2] ?? SPEC_SOURCE_URL;
  const started = Date.now();
  const step = (msg: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${msg}`);
  step(`loading ${input}`);
  const raw = await loadSpec(input);
  step(`pruning ${raw.length} bytes`);
  const meta = writePruned(raw, SPEC_DIR, new Date().toISOString().slice(0, 10));
  step(`wrote ${SPEC_DIR} (${meta.prunedSchemas} schemas, ${meta.prunedBytes} bytes)`);
  console.log("Next: run `bun run openrouter:generate` to regenerate the schemas, then `bun run openrouter:check`.");
}
