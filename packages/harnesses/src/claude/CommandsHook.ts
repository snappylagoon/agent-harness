import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { WorkerId, findWorker, isEmbeddedUrl } from "@agent-harness/core/Workers";

/** The hook program is a file beside the bundle's entry (registered in `WORKERS`), or the source file from a checkout. */
const SOURCE = fileURLToPath(new URL("../../../agent/src/tools/CommandsHook.ts", import.meta.url));

export const CommandsHookState = { Ready: "ready", Missing: "missing" } as const;
export type CommandsHookLocation =
  | { readonly state: typeof CommandsHookState.Ready; readonly path: string }
  | { readonly state: typeof CommandsHookState.Missing; readonly reason: string };

export type CommandsHookSearch = {
  readonly from?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly source?: string;
  readonly exists?: (path: string) => boolean;
};

/** Where the command-rules hook is, so Claude Code can run it. Missing says why (a compiled executable cannot run a script it embeds). */
export function locateCommandsHook(search: CommandsHookSearch = {}): CommandsHookLocation {
  const from = search.from ?? import.meta.url;
  const exists = search.exists ?? existsSync;
  let found: string | null;
  try {
    found = findWorker(WorkerId.CommandsHook, from, search.env ?? process.env);
  } catch (error) {
    return { state: CommandsHookState.Missing, reason: error instanceof Error ? error.message : String(error) };
  }
  if (found !== null && !isEmbeddedUrl(found)) {
    const path = fileURLToPath(found);
    if (exists(path)) return { state: CommandsHookState.Ready, path };
  }
  const source = search.source ?? SOURCE;
  if (exists(source)) return { state: CommandsHookState.Ready, path: source };
  return {
    state: CommandsHookState.Missing,
    reason: isEmbeddedUrl(from)
      ? "this is a compiled executable: the hook is a script inside it and Claude Code cannot run it"
      : "CommandsHook.js was not found beside the engine (the build ships it with --registered-workers) and the source file is absent",
  };
}
