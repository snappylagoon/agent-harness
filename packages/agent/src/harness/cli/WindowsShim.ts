
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const SHIM_TARGET = /"%_prog%"\s+"%dp0%\\([^"]+)"\s+%\*/i;

export type AiLaunch = { readonly command: string; readonly args: readonly string[] };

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
  const bundled = resolve(base, "node.exe");
  return { command: existsSync(bundled) ? bundled : "node", args: [script, ...args] };
}
