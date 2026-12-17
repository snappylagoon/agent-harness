// `bun run test:webview2`: run each tests/e2e/*.webview2.ts spec against the real desktop app, one after the other, each as `bun <file>` in a child.
//
//   bun scripts/RunWebview2.ts [--require-build] [name-filter]
//
// The specs are not *.test.ts on purpose: `bun test` (bunfig root = tests) must not start a desktop app. Per spec, without its built app (the managed build for the UI Automation specs, `UIA_SPECS`; the CDP-attachable exe for the others) the run prints
// `PENDING: <reason>` and exits 0, unless `--require-build` is given (then it exits 1). Every spec has a 10 minute limit (`STALE: <file>`), prints its elapsed
// seconds, and the processes it started are stopped at the end in every case.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { BUILD_HINT, MANAGED_BUILD_HINT, desktopExe, managedDesktopExe } from "../tests/e2e/support/Desktop";
import { cleanupAll, killTree, startProcess } from "../tests/e2e/support/Process";
import { AWS_PROFILE } from "../tests/e2e/support/Uia";

const ROOT = resolve(import.meta.dir, "..");
const E2E = join(ROOT, "tests", "e2e");
const PER_FILE_MS = 10 * 60_000;
/** Specs driven through UI Automation on the managed build (`bun run app:desktop:local:build`); every other spec needs the CDP-attachable exe. */
export const UIA_SPECS: readonly string[] = ["PluginData.webview2.ts"];

/** Why a spec cannot run now (a PENDING reason), or null when it can. */
export function gateOf(file: string, platform: string, exes: { readonly cdp: string | null; readonly managed: string | null }): string | null {
  if (platform !== "win32") {
    return "WebView2 runs on Windows only";
  }
  if (UIA_SPECS.includes(file)) {
    return exes.managed === null ? MANAGED_BUILD_HINT : null;
  }
  return exes.cdp === null ? BUILD_HINT : null;
}

/** Whether the AWS profile is baked into the managed engine bundle by a build made with AGENT_HARNESS_DEV_AWS_PROFILE (the engine runs with a cleared environment, so this is the only way it finds the SSO login), or false. */
export function bakedAwsProfile(managedExe: string, profile: string): boolean {
  const root = join(dirname(managedExe), "managed");
  if (!existsSync(root)) return false;
  return readdirSync(root).some((digest) => {
    const engine = join(root, digest, "engine", "engine.js");
    return existsSync(engine) && readFileSync(engine, "utf8").includes(profile);
  });
}

async function runFile(file: string): Promise<boolean> {
  const begin = Date.now();
  const child = Bun.spawn(["bun", join(E2E, file)], { cwd: ROOT, stdout: "inherit", stderr: "inherit", stdin: "ignore" });
  let stale = false;
  const timer = setTimeout(() => {
    stale = true;
    console.error(`STALE: ${file}`);
    killTree(child.pid);
  }, PER_FILE_MS);
  const code = await child.exited;
  clearTimeout(timer);
  const seconds = ((Date.now() - begin) / 1000).toFixed(1);
  const ok = code === 0 && !stale;
  console.log(`${ok ? "PASS" : "FAIL"} ${file} (${seconds}s)`);
  return ok;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const requireBuild = args.includes("--require-build");
  const filter = args.find((one) => !one.startsWith("--")) ?? "";
  const files = readdirSync(E2E).filter((name) => name.endsWith(".webview2.ts") && name.includes(filter)).sort();
  if (files.length === 0) {
    console.log("PENDING: no tests/e2e/*.webview2.ts spec found");
    return requireBuild ? 1 : 0;
  }
  const exes = { cdp: desktopExe(), managed: managedDesktopExe() };
  let failed = 0;
  let skipped = 0;
  for (const file of files) {
    const pending = gateOf(file, process.platform, exes);
    if (pending !== null) {
      console.log(`PENDING: ${pending} (${file})`);
      skipped++;
      continue;
    }
    if (UIA_SPECS.includes(file) && exes.managed !== null && !bakedAwsProfile(exes.managed, AWS_PROFILE)) {
      console.log(`FAIL: the managed build has no AWS profile baked in, so its engine cannot reach the models. Build it with: bun run app:desktop:aws:build (profile ${AWS_PROFILE}; docs/MODELS.md, "Profiles") (${file})`);
      failed++;
      continue;
    }
    if (!(await runFile(file))) {
      failed++;
    }
  }
  console.log(`webview2: ${files.length - failed - skipped} of ${files.length} specs passed${skipped > 0 ? `, ${skipped} pending` : ""}`);
  return failed === 0 && !(requireBuild && skipped > 0) ? 0 : 1;
}

if (import.meta.main) {
  let code = 1;
  try {
    code = await main();
  } finally {
    cleanupAll();
  }
  process.exit(code);
}
