import { basename, dirname, join } from "node:path";

// The pure parts of the rebuild runner (scripts/RebuildDesktop.ts), kept here so tests reach them through the app's public alias.

/** The two slots of a checkout: sibling worktrees next to the main checkout. */
export function slotsOf(main: string): readonly [string, string] {
  const worktrees = join(dirname(main), `${basename(main)}-worktrees`);
  return [join(worktrees, "app-run"), join(worktrees, "app-run-b")];
}

/** The environment of the build: nothing of the running app's own settings, only the chosen model profile. */
export function buildEnv(env: Readonly<Record<string, string | undefined>>, profile: string): Record<string, string | undefined> {
  const kept = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(AGENT_HARNESS_|TAURI_)/i.test(key)));
  return profile === "" ? kept : { ...kept, AGENT_HARNESS_MODEL_PROFILE: profile };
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
