import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { SYSTEM_PROMPT_HISTORY_LIMIT, SystemPromptVersionSource } from "@agent-harness/core";

import { SYSTEM_PROMPT_HISTORY_FILE } from "../SystemPrompt";

/** The two texts of the system prompt at one save. `null` is "no file". */
export type SystemPromptTexts = { readonly replacement: string | null; readonly addition: string | null };

export type SystemPromptVersion = SystemPromptTexts & {
  readonly version: number;
  readonly at: string;
  readonly source: SystemPromptVersionSource;
};

type HistoryFile = { readonly last: number; readonly versions: readonly SystemPromptVersion[] };

const EMPTY: HistoryFile = { last: 0, versions: [] };

const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

function isVersion(value: unknown): value is SystemPromptVersion {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const one = value as Record<string, unknown>;
  return Number.isInteger(one.version) && typeof one.at === "string" && typeof one.source === "string" && textOrNull(one.replacement) && textOrNull(one.addition);
}

/** The history file of the folder. A missing or damaged file is an empty history: it never stops a read or a save. */
function readFile(dir: string): HistoryFile {
  const path = join(dir, SYSTEM_PROMPT_HISTORY_FILE);
  try {
    if (!existsSync(path)) {
      return EMPTY;
    }
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const body = parsed as { last?: unknown; versions?: unknown };
    if (typeof body !== "object" || body === null || !Array.isArray(body.versions) || !body.versions.every(isVersion)) {
      return EMPTY;
    }
    const versions = (body.versions as readonly SystemPromptVersion[]).slice(0, SYSTEM_PROMPT_HISTORY_LIMIT);
    const newest = versions.reduce((most, one) => Math.max(most, one.version), 0);
    return { last: Math.max(newest, Number.isInteger(body.last) ? (body.last as number) : 0), versions };
  } catch {
    return EMPTY;
  }
}

/** The kept versions, newest first. */
export const readHistory = (dir: string | undefined): readonly SystemPromptVersion[] => (dir === undefined ? [] : readFile(dir).versions);

const same = (a: SystemPromptTexts, b: SystemPromptTexts): boolean => a.replacement === b.replacement && a.addition === b.addition;

/**
 * The history with one save added, or null when the save changed nothing (its texts are those of the newest version; with no version yet, "no file").
 * The newest goes first, the list is cut to `SYSTEM_PROMPT_HISTORY_LIMIT` and numbers only go up.
 */
export function withSave(dir: string, texts: SystemPromptTexts, now: Date = new Date()): HistoryFile | null {
  const history = readFile(dir);
  const latest = history.versions[0] ?? { replacement: null, addition: null };
  if (same(latest, texts)) {
    return null;
  }
  const next: SystemPromptVersion = { version: history.last + 1, at: now.toISOString(), source: SystemPromptVersionSource.App, replacement: texts.replacement, addition: texts.addition };
  return { last: next.version, versions: [next, ...history.versions].slice(0, SYSTEM_PROMPT_HISTORY_LIMIT) };
}

/** Writes the history through a temporary file and a rename, so a reader sees the old file or the new one and never half of it. */
export function writeHistory(dir: string, history: HistoryFile): void {
  const path = join(dir, SYSTEM_PROMPT_HISTORY_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(history, null, 2)}\n`, "utf8");
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
