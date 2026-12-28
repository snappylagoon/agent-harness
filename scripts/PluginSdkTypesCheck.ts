import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { CORDIS, runRelease, SDK_NAME } from "./PluginSdkRelease";

const CLOCK_SRC = resolve("packages/plugin-clock/src");
const CLOCK_SOURCE_FILES: readonly string[] = ["index.ts", "System.ts", "Manual.ts"];
const TSC_TIMEOUT_MS = 60_000;

export type SdkTypeVerification = {
  readonly ok: boolean;
  readonly lines: readonly string[];
  readonly cordisPeer: string;
  readonly sdkDir: string;
};

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * The real isolated TypeScript check for the official Clock plugin.
 *
 * It releases the SDK (bundled JS plus the self-contained declarations) into a
 * temporary consumer, links only the host Cordis peer, copies the Clock source
 * next to it, and typechecks that source with `tsc`. No `repo` condition, no
 * `paths`, and no `@agent-harness/kernel` or `@agent-harness/core` is on the
 * consumer's module path, so this proves the declarations resolve on their own.
 */
export async function verifySdkTypes(): Promise<SdkTypeVerification> {
  mkdirSync("work", { recursive: true });
  const consumer = mkdtempSync(resolve("work/plugin-sdk-types-"));
  try {
    return await checkTypes(consumer);
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
}

async function checkTypes(consumer: string): Promise<SdkTypeVerification> {
  const lines: string[] = [];
  const log = (line: string): void => {
    lines.push(line);
    console.log(line);
  };

  const cordisPeer = resolve("node_modules", CORDIS);
  if (!existsSync(cordisPeer)) {
    log(`missing host Cordis peer ${cordisPeer}; install dependencies before this check`);
    return { ok: false, lines, cordisPeer, sdkDir: "" };
  }

  const sdkDir = join(consumer, "node_modules", SDK_NAME);
  mkdirSync(join(consumer, "node_modules", "@deepseek-ai"), { recursive: true });
  symlinkSync(cordisPeer, join(consumer, "node_modules", CORDIS), "junction");
  await runRelease(sdkDir, log);
  log(`released SDK -> ${sdkDir}`);

  const srcDir = join(consumer, "src");
  mkdirSync(srcDir, { recursive: true });
  for (const file of CLOCK_SOURCE_FILES) {
    copyFileSync(join(CLOCK_SRC, file), join(srcDir, file));
  }
  writeJson(join(consumer, "tsconfig.json"), {
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      lib: ["ESNext"],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
    },
    include: ["src"],
  });

  log(`typecheck isolated Clock source against ${SDK_NAME} + ${CORDIS}`);
  const run = spawnSync(process.execPath, ["x", "tsc", "--noEmit", "-p", "."], {
    cwd: consumer,
    encoding: "utf8",
    timeout: TSC_TIMEOUT_MS,
  });
  for (const line of `${run.stdout ?? ""}${run.stderr ?? ""}`.split(/\r?\n/)) {
    if (line.trim() !== "") lines.push(line);
  }

  const ok = run.status === 0;
  log(`tsc exit ${run.status}; type check ${ok ? "PASSED" : "FAILED"}`);
  return { ok, lines, cordisPeer, sdkDir };
}

if (import.meta.main) {
  try {
    const result = await verifySdkTypes();
    for (const line of result.lines) console.log(`  ${line}`);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
