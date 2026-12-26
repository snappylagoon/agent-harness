// The pure parts of the rebuild runner (`scripts/RebuildDesktop.ts`), kept browser-safe (no `node:*` imports) so tests and the app
// share one public module without breaking `BrowserSafeImports.test.ts`.

/** Drops a Windows `\\?\` verbatim prefix (`\\?\C:\...` -> `C:\...`, `\\?\UNC\srv\share` -> `\\srv\share`). */
export function plainWindowsPath(path: string): string {
  if (path.startsWith("\\\\?\\UNC\\")) return `\\\\${path.slice("\\\\?\\UNC\\".length)}`;
  if (/^\\\\\?\\[A-Za-z]:/.test(path)) return path.slice("\\\\?\\".length);
  return path;
}

/** The two slots of a checkout: sibling worktrees next to the main checkout, preserving the path's separator. */
export function slotsOf(main: string): readonly [string, string] {
  const clean = plainWindowsPath(main).replace(/[\\/]+$/, "");
  const sep = clean.includes("\\") ? "\\" : "/";
  const at = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  const parent = at >= 0 ? clean.slice(0, at) : ".";
  const name = at >= 0 ? clean.slice(at + 1) : clean;
  const worktrees = `${parent}${sep}${name}-worktrees`;
  return [`${worktrees}${sep}app-run`, `${worktrees}${sep}app-run-b`];
}

/** The environment of the build: nothing of the running app's own settings, only the chosen model profile. */
export function buildEnv(env: Readonly<Record<string, string | undefined>>, profile: string): Record<string, string | undefined> {
  const kept = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(AGENT_HARNESS_|TAURI_|(?:DEEPSEEK|OPENROUTER)_API_KEY$)/i.test(key)));
  return profile === "" ? kept : { ...kept, AGENT_HARNESS_MODEL_PROFILE: profile };
}

/** Only the final launcher receives inherited provider keys. */
export function launchEnv(build: Record<string, string | undefined>, source: Readonly<Record<string, string | undefined>>) {
  const env = { ...build };
  for (const name of ["DEEPSEEK_API_KEY", "OPENROUTER_API_KEY"]) {
    if (source[name] !== undefined) env[name] = source[name];
  }
  return env;
}

/** `local/rebuild.json`: the command to run before the build, per profile. A missing or broken file means no hook. */
export function hookOf(text: string | null, profile: string): readonly string[] | null {
  if (text === null) return null;
  try {
    const before = (JSON.parse(text) as { before?: Record<string, unknown> }).before?.[profile];
    return Array.isArray(before) && before.length > 0 && before.every((part) => typeof part === "string") ? (before as string[]) : null;
  } catch {
    return null;
  }
}
