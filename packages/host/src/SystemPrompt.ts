import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";


export type SystemPromptSource = {
  readonly file?: string;
  readonly dir?: string;
};

export const SYSTEM_PROMPT_FILE = "system_prompt.md";
export const SYSTEM_PROMPT_APPEND_FILE = "system_prompt.append.md";
/** The last versions of the two texts, in the same folder (docs/SYSTEM_PROMPT.md). */
export const SYSTEM_PROMPT_HISTORY_FILE = "system_prompt.history.json";

export function readPromptFile(path: string | undefined): string | null {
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

export function readSystemPrompt(source: SystemPromptSource | undefined): string | null {
  if (source === undefined) {
    return null;
  }
  const base = readPromptFile(source.dir === undefined ? undefined : join(source.dir, SYSTEM_PROMPT_FILE)) ?? readPromptFile(source.file);
  const added = readPromptFile(source.dir === undefined ? undefined : join(source.dir, SYSTEM_PROMPT_APPEND_FILE));
  const joined = [base, added].filter((part): part is string => part !== null).join("\n\n");
  return joined === "" ? null : joined;
}
