import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HarnessDescriptor } from "./Descriptors";

/** The first file on PATH that is the executable, or on Windows one of its shim names. */
export function resolveExecutable(descriptor: HarnessDescriptor, pathEnv: string): string | null {
  const names = process.platform === "win32" ? descriptor.windowsNames : [descriptor.executable];
  for (const dir of pathEnv.split(process.platform === "win32" ? ";" : ":").filter(Boolean)) {
    for (const name of names) {
      const full = join(dir, name);
      if (existsSync(full)) return full;
    }
  }
  return null;
}
