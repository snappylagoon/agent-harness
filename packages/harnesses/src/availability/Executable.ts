import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HarnessDescriptor } from "./Descriptors";

export function resolveExecutable(descriptor: Pick<HarnessDescriptor, "executable" | "windowsNames">, pathEnv: string, platform: NodeJS.Platform = process.platform): string | null {
  const windows = platform === "win32";
  const names = windows ? descriptor.windowsNames : [descriptor.executable];
  for (const dir of pathEnv.split(windows ? ";" : ":").filter(Boolean)) {
    for (const name of names) {
      const full = join(dir, name);
      if (existsSync(full)) return full;
    }
  }
  return null;
}
