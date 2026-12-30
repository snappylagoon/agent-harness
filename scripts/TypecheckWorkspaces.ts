import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { goldenBunCommand } from "./golden/BunCommand";
import { workspacePackages, type WorkspacePackage } from "./EnsureWorkspace";

const ROOT = resolve(import.meta.dir, "..");
const STEP_TIMEOUT_MS = 600_000;

type PackageManifest = { readonly scripts?: Readonly<Record<string, unknown>> };

function typecheckScript(dir: string): string | undefined {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as PackageManifest;
  const script = manifest.scripts?.["typecheck"];
  return typeof script === "string" && script.trim() !== "" ? script : undefined;
}

export function typecheckTargets(root: string = ROOT): WorkspacePackage[] {
  return workspacePackages(root).filter((one) => typecheckScript(one.dir) !== undefined);
}

export type TypecheckPosition = { readonly index: number; readonly total: number };
export type TypecheckRunner = (target: WorkspacePackage, position: TypecheckPosition) => number | null;
export type TypecheckOutcome = { readonly ok: true } | { readonly ok: false; readonly target: WorkspacePackage; readonly status: number | null };

export type TypecheckOptions = {
  readonly run?: TypecheckRunner;
  readonly log?: (line: string) => void;
  readonly clock?: () => number;
};

const label = (root: string, target: WorkspacePackage): string => relative(root, target.dir).replaceAll("\\", "/") || ".";

function spawnTypecheck(target: WorkspacePackage, dir: string): number | null {
  const [, ...args] = goldenBunCommand([process.execPath, "run", "typecheck"], process.env["LIVE"] === "1");
  const result = spawnSync(process.execPath, args, { cwd: target.dir, stdio: "inherit", timeout: STEP_TIMEOUT_MS });
  if (result.error !== undefined) {
    if ((result.error as NodeJS.ErrnoException).code === "ETIMEDOUT") console.error(`STALE: typecheck ${target.name} (${dir})`);
    throw result.error;
  }
  return result.status;
}

const seconds = (milliseconds: number): string => (milliseconds / 1000).toFixed(1);

export function runTypechecks(root: string = ROOT, options: TypecheckOptions = {}): TypecheckOutcome {
  const log = options.log ?? ((line: string) => console.log(line));
  const clock = options.clock ?? (() => Date.now());
  const started = clock();
  const targets = typecheckTargets(root);
  const run: TypecheckRunner = options.run ?? ((target: WorkspacePackage) => spawnTypecheck(target, label(root, target)));
  for (const [offset, target] of targets.entries()) {
    const dir = label(root, target);
    const position: TypecheckPosition = { index: offset + 1, total: targets.length };
    log(`typecheck: [${position.index}/${position.total}] ${target.name} (${dir}) elapsed ${seconds(clock() - started)}s`);
    const status = run(target, position);
    if (status !== 0) {
      log(`typecheck: failed ${target.name} (${dir}) exit ${status ?? "signal"} elapsed ${seconds(clock() - started)}s`);
      return { ok: false, target, status };
    }
  }
  log(`typecheck: ${targets.length} workspace scripts passed in ${seconds(clock() - started)}s`);
  return { ok: true };
}

if (import.meta.main) {
  if (process.argv.includes("--list")) {
    for (const target of typecheckTargets(ROOT)) {
      console.log(`${label(ROOT, target)}\t${target.name}`);
    }
  } else {
    const outcome = runTypechecks(ROOT);
    if (!outcome.ok) {
      process.exit(typeof outcome.status === "number" && outcome.status > 0 ? outcome.status : 1);
    }
  }
}
