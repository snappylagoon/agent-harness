import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The agent's system prompt, as files (docs/SYSTEM_PROMPT.md). Plain markdown, read again at the start of every turn, so an edit applies to the next turn with
 * no restart. It follows the shape of pi's (replace the default with `SYSTEM.md`, add to it with `APPEND_SYSTEM.md`):
 *
 * - the **prompt** is `<dir>/system_prompt.md` when that file exists, else `file` (the one the program ships, `config/system_prompt.md`);
 * - the **addition** is `<dir>/system_prompt.append.md`, put after the prompt, so a person adds a rule without copying the whole text.
 *
 * A file that is missing or has only white space counts as absent; one that cannot be read is skipped (the turn must not fail for a prompt).
 */

export type SystemPromptSource = {
  /** The prompt the program ships. */
  readonly file?: string;
  /** The person's folder: its `system_prompt.md` replaces `file`, its `system_prompt.append.md` is added after. */
  readonly dir?: string;
};

export const SYSTEM_PROMPT_FILE = "system_prompt.md";
export const SYSTEM_PROMPT_APPEND_FILE = "system_prompt.append.md";

function read(path: string | undefined): string | null {
  if (path === undefined || !existsSync(path)) {
    return null;
  }
  try {
    if (!statSync(path).isFile()) {
      return null;
    }
    const text = readFileSync(path, "utf8").trim();
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

/** The system prompt now: the person's file or the shipped one, then the addition; null when there is none. */
export function readSystemPrompt(source: SystemPromptSource | undefined): string | null {
  if (source === undefined) {
    return null;
  }
  const base = read(source.dir === undefined ? undefined : join(source.dir, SYSTEM_PROMPT_FILE)) ?? read(source.file);
  const added = read(source.dir === undefined ? undefined : join(source.dir, SYSTEM_PROMPT_APPEND_FILE));
  const joined = [base, added].filter((part): part is string => part !== null).join("\n\n");
  return joined === "" ? null : joined;
}
