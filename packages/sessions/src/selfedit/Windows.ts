import { isAbsolute, join, parse } from "node:path";

/** Native launcher supplies OS SystemRoot. Resolve trusted tools without PATH or ambient user environment. */
export function selfEditWindowsTools(compilerDirectory?: string) {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) throw new Error("OS Windows root is unavailable");
  return {
    executable: join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    environment: { SystemRoot: systemRoot, SystemDrive: parse(systemRoot).root.replace(/[\\/]$/, ""), ...(compilerDirectory === undefined ? {} : { TEMP: compilerDirectory, TMP: compilerDirectory }) },
  };
}
