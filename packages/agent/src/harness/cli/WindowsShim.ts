/**
 * Windows launches for npm's `.cmd` shims.
 *
 * Node and Bun refuse to spawn a `.cmd` or `.bat` file directly (`EINVAL`, the fix for CVE-2024-27980): running one means
 * going through `cmd.exe`, where an argument is shell-quoted and a model name or a path could carry shell syntax. npm's
 * shims all do one thing, `node <package>\dist\cli.js %*`, so the safe launch is that: read the shim, find the script, and
 * run `node` on it with the same argument array. Nothing of an argument is ever in a shell string.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** What the npm shim runs: `"%_prog%"  "%dp0%\node_modules\pkg\dist\cli.js" %*`. */
const SHIM_TARGET = /"%_prog%"\s+"%dp0%\\([^"]+)"\s+%\*/i;

export type AiLaunch = { readonly command: string; readonly args: readonly string[] };

/**
 * The command and arguments to spawn for `command`: unchanged, except for a Windows `.cmd` / `.bat` npm shim, which
 * becomes `node <script> ...args`. A shim that is not npm's is refused rather than run through a shell.
 */
export function launchable(command: string, args: readonly string[], platform: string = process.platform): AiLaunch {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) {
    return { command, args };
  }
  const text = readFileSync(command, "utf8");
  const target = SHIM_TARGET.exec(text);
  if (target === null || target[1] === undefined) {
    throw new Error(
      `${command} is a batch file that is not an npm shim: it cannot be started without a shell (arguments are never put in one)`,
    );
  }
  const base = dirname(command);
  const script = resolve(base, target[1]);
  // npm puts a node.exe beside the shim when it was installed with one; otherwise the shim uses node from the PATH.
  const bundled = resolve(base, "node.exe");
  return { command: existsSync(bundled) ? bundled : "node", args: [script, ...args] };
}
