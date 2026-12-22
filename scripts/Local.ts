import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

export type Stdio = "inherit" | "pipe" | "ignore";

export interface RunLocalOptions {
  readonly root: string;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  /** How the child process is wired to this process. Default `inherit`. */
  readonly stdio?: Stdio;
}

/** A script name is one plain file name: no separator and no dot. */
export function isScriptName(name: string): boolean {
  return name.length > 0 && !/[/\\.]/.test(name);
}

export function listScripts(localDir: string): string[] {
  const dir = join(localDir, "scripts");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => file.slice(0, -".ts".length))
    .sort();
}

export function scriptCommand(localDir: string, name: string, args: readonly string[]): string[] {
  return [process.execPath, join(localDir, "scripts", `${name}.ts`), ...args];
}

export async function runLocal(argv: readonly string[], options: RunLocalOptions): Promise<number> {
  const out = options.stdout ?? ((line: string) => console.log(line));
  const err = options.stderr ?? ((line: string) => console.error(line));
  const stdio = options.stdio ?? "inherit";
  const localDir = join(options.root, "local");
  const [name, ...args] = argv;
  if (name === undefined) {
    if (!existsSync(join(localDir, "scripts"))) {
      err("no local/scripts folder");
      return 1;
    }
    for (const script of listScripts(localDir)) out(script);
    return 0;
  }
  if (!isScriptName(name)) {
    err(`invalid local script name: ${name}`);
    return 1;
  }
  if (!listScripts(localDir).includes(name)) {
    err(`unknown local script: ${name}`);
    return 1;
  }
  const proc = Bun.spawn(scriptCommand(localDir, name, args), { cwd: options.root, stdin: stdio, stdout: stdio, stderr: stdio });
  return await proc.exited;
}

if (import.meta.main) {
  process.exit(await runLocal(process.argv.slice(2), { root: ROOT }));
}
