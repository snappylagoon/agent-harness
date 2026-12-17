// `bun run icons:sync`: download the AI lab, provider and model icons of models.dev and OpenRouter into the app's assets (docs/AI_ICONS.md).
//
//   bun scripts/SyncAiIcons.ts            download, validate and write the icons and manifest.json
//   bun scripts/SyncAiIcons.ts --check    download nothing; verify the manifest against the files on disk; exit 1 on drift
//
// It prints a progress line per step and every N items with the elapsed seconds, and `STALE: <step>` (exit 1) when nothing moved for 2 minutes or the
// whole run took over 8 minutes. A request has a 20 s timeout and 2 retries.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { ICON_ALIASES } from "./ai-icons/Aliases";
import { verifyManifest, syncIcons } from "./ai-icons/Lib";
import type { Get, IconManifest, Reply } from "./ai-icons/Lib";

const ROOT = resolve(import.meta.dir, "..");
export const ICONS_DIR = join(ROOT, "apps", "agent-harness-app", "src", "assets", "ai-icons");
const MANIFEST = "manifest.json";
const REQUEST_TIMEOUT_MS = 20_000;
const RETRIES = 2;
const STALL_MS = 120_000;
const TOTAL_MS = 8 * 60_000;

/** The manifest and svg files of a folder, verified: the problems (empty when there is no drift). */
export function checkFolder(dir: string): string[] {
  const path = join(dir, MANIFEST);
  if (!existsSync(path)) {
    return [`${MANIFEST} is missing`];
  }
  const manifest = JSON.parse(readFileSync(path, "utf8")) as IconManifest;
  const files = new Map<string, Uint8Array>();
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".svg")) {
      files.set(name, readFileSync(join(dir, name)));
    }
  }
  return verifyManifest(manifest, files);
}

/** Write the files and the manifest, and remove the svg files that are no longer listed. */
export function writeFolder(dir: string, files: ReadonlyMap<string, string>, manifest: IconManifest): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".svg") && !files.has(name)) {
      rmSync(join(dir, name));
    }
  }
  for (const [name, svg] of files) {
    writeFileSync(join(dir, name), svg);
  }
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
}

async function main(): Promise<number> {
  if (process.argv.includes("--check")) {
    const problems = checkFolder(ICONS_DIR);
    for (const problem of problems) {
      console.error(`DRIFT: ${problem}`);
    }
    console.log(problems.length === 0 ? "ai icons: manifest and files agree" : `ai icons: ${problems.length} problem(s); run bun run icons:sync`);
    return problems.length === 0 ? 0 : 1;
  }

  const started = Date.now();
  let lastMove = Date.now();
  let step = "start";
  const log = (line: string) => {
    lastMove = Date.now();
    if (line.startsWith("step ")) {
      step = line.slice(5);
    }
    console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${line}`);
  };
  const watchdog = setInterval(() => {
    if (Date.now() - lastMove > STALL_MS || Date.now() - started > TOTAL_MS) {
      console.error(`STALE: ${step}`);
      process.exit(1);
    }
  }, 5000);

  const get: Get = async (url) => {
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        const reply: Reply = { status: response.status, type: response.headers.get("content-type") ?? "", bytes: new Uint8Array(await response.arrayBuffer()) };
        if (response.status < 500) {
          return reply;
        }
      } catch {
        // retry
      }
    }
    return null;
  };

  try {
    const { manifest, files, rejected } = await syncIcons({ get, aliases: ICON_ALIASES, log });
    for (const one of rejected) {
      console.log(`rejected ${one.source} ${one.id}: ${one.why}`);
    }
    writeFolder(ICONS_DIR, files, manifest);
    const counts = { "models.dev": 0, openrouter: 0 };
    for (const entry of Object.values(manifest.icons)) {
      counts[entry.source]++;
    }
    log(`done: ${Object.keys(manifest.icons).length} icons (models.dev ${counts["models.dev"]}, openrouter ${counts.openrouter}), ${Object.keys(manifest.aliases).length} aliases, ${manifest.missing.length} missing`);
    return 0;
  } catch (error) {
    console.error(`FAILED: ${step}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    clearInterval(watchdog);
  }
}

if (import.meta.main) {
  process.exit(await main());
}
