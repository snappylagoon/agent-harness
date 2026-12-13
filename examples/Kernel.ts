import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

import { bootHarness, loadPluginsConfig } from "@agent-harness/kernel";

// Boots the plugin kernel from a plugins file, with watching on, for manual development.
//
// Usage:  bun examples/Kernel.ts [plugins file] [--no-watch]        (default: config/plugins.yaml)
//
// Edit a plugin's source, a skill, the model catalogue or the plugins file while it runs and watch the log: each change is a
// reload (applied, unchanged or rolled-back) or a sync of the file. The registries are printed at start and after every change.
// Stop with Ctrl-C.
const args = process.argv.slice(2);
const watching = !args.includes("--no-watch");
const file = resolve(args.find((arg) => !arg.startsWith("--")) ?? "config/plugins.yaml");

// the default storage row writes a sqlite file under ./data
mkdirSync("data", { recursive: true });
if (!existsSync(file)) {
  throw new Error(`no plugins file at ${file}`);
}

const stamp = (): string => new Date().toISOString().slice(11, 23);
const log = (line: string): void => console.log(`${stamp()}  ${line}`);

function report(kernel: Awaited<ReturnType<typeof bootHarness>>): void {
  const snapshot = kernel.snapshot();
  for (const plugin of snapshot.plugins) {
    const extra = [plugin.swaps === undefined ? "" : `swaps ${plugin.swaps}`, plugin.bundle ?? "", plugin.error ?? ""].filter((part) => part !== "");
    console.log(`  ${plugin.status.padEnd(9)} ${plugin.id.padEnd(12)} ${plugin.via.padEnd(9)} ${extra.join("  ")}`);
  }
  for (const [registry, rows] of Object.entries(snapshot.registries)) {
    console.log(`  ${registry.padEnd(10)} ${rows.map((row) => row.id).join(", ") || "(none)"}`);
  }
  const { reload } = snapshot;
  console.log(`  reload     swaps ${reload.swaps}, sweeps ${reload.sweeps}, bundles ${reload.bundles}${reload.needsRecycle ? `, RECYCLE ADVISED: ${reload.recycleAdvice}` : ""}`);
  if (snapshot.configError !== undefined) {
    console.log(`  plugins file: ${snapshot.configError}`);
  }
}

let kernel: Awaited<ReturnType<typeof bootHarness>> | undefined;
kernel = await bootHarness({
  plugins: loadPluginsConfig(file).plugins,
  reload: {
    onResult: (result) => {
      log(`reload ${result.id}: ${result.status}${result.stage === undefined ? "" : ` at ${result.stage}`}${result.error === undefined ? "" : ` (${result.error})`} in ${result.ms} ms`);
      if (kernel !== undefined && result.status !== "unchanged") {
        report(kernel);
      }
    },
    onRecycle: (reason) => log(`a recycle (a new process) is advised: ${reason}`),
  },
});
log(`booted from ${file}`);
report(kernel);

if (watching) {
  kernel.watch({
    config: file,
    onConfigSync: (outcome) => {
      log(outcome.error === undefined ? "plugins file synced" : `plugins file refused: ${outcome.error}`);
      report(kernel!);
    },
  });
  log("watching plugin sources, data files and the plugins file; Ctrl-C to stop");
}

process.on("SIGINT", () => {
  void kernel?.dispose().finally(() => process.exit(0));
});
if (!watching) {
  await kernel.dispose();
}
