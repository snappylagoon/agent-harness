// `bun run test:webview2`: run each tests/e2e/*.webview2.ts spec against the real desktop app, one after the other, each as `bun <file>` in a child.
//
//   bun scripts/RunWebview2.ts [--require-build] [name-filter]
//
// The specs are not *.test.ts on purpose: `bun test` (bunfig root = tests) must not start a desktop app. Without the built app the run prints
// `PENDING: <reason>` and exits 0, unless `--require-build` is given (then it exits 1). Every spec has a 10 minute limit (`STALE: <file>`), prints its elapsed
// seconds, and the processes it started are stopped at the end in every case.
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { BUILD_HINT, desktopExe } from "../tests/e2e/support/Desktop";
import { cleanupAll, killTree, startProcess } from "../tests/e2e/support/Process";

const ROOT = resolve(import.meta.dir, "..");
const E2E = join(ROOT, "tests", "e2e");
const PER_FILE_MS = 10 * 60_000;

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
  if (process.platform !== "win32" || desktopExe() === null) {
    const reason = process.platform !== "win32" ? "WebView2 runs on Windows only" : BUILD_HINT;
    console.log(`PENDING: ${reason}`);
    return requireBuild ? 1 : 0;
  }
  const files = readdirSync(E2E).filter((name) => name.endsWith(".webview2.ts") && name.includes(filter)).sort();
  if (files.length === 0) {
    console.log("PENDING: no tests/e2e/*.webview2.ts spec found");
    return requireBuild ? 1 : 0;
  }
  let failed = 0;
  for (const file of files) {
    if (!(await runFile(file))) {
      failed++;
    }
  }
  console.log(`webview2: ${files.length - failed} of ${files.length} specs passed`);
  return failed === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main();
} finally {
  cleanupAll();
}
process.exit(code);
