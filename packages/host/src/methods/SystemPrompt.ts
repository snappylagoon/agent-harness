import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { AiErrorCode, SYSTEM_PROMPT_MAX_BYTES, SystemPromptErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { SessionConflict, SessionRefused } from "@agent-harness/sessions/services";

import type { Bus } from "@agent-harness/event-bus";
import { readPromptFile, readSystemPrompt, SYSTEM_PROMPT_APPEND_FILE, SYSTEM_PROMPT_FILE, SYSTEM_PROMPT_HISTORY_FILE } from "../SystemPrompt";
import type { SystemPromptSource } from "../SystemPrompt";
import { publishHostEvent } from "./Changes";
import { readHistory, withSave, writeHistory } from "./SystemPromptHistory";
import type { SystemPromptVersion } from "./SystemPromptHistory";


export type SystemPromptView = {
  readonly builtin: string;
  readonly replacement: string | null;
  readonly addition: string | null;
  readonly effective: string;
  readonly writable: boolean;
  readonly revision: string;
  /** The last versions of the two texts, newest first. */
  readonly versions: readonly SystemPromptVersion[];
};

export type SetSystemPromptInput = {
  readonly replacement?: string | null;
  readonly addition?: string | null;
  readonly expectedRevision?: string;
};

type SystemPromptHost = {
  readonly tenant: string;
  readonly systemPromptSource: SystemPromptSource | undefined;
  bus(): Promise<Bus>;
};

const folderOf = (host: SystemPromptHost): string => {
  const dir = host.systemPromptSource?.dir;
  if (dir === undefined) {
    throw new SessionRefused(SystemPromptErrorCode.NotConfigured, "this host keeps no system prompt folder: start it with a system prompt folder (--system-prompt-dir)");
  }
  return resolve(dir);
};

const rawOf = (path: string): string => {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  } catch {
    return "";
  }
};

function revisionOf(dir: string | undefined): string {
  const files = dir === undefined ? ["", ""] : [rawOf(join(dir, SYSTEM_PROMPT_FILE)), rawOf(join(dir, SYSTEM_PROMPT_APPEND_FILE))];
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}

export function getSystemPrompt(host: Pick<SystemPromptHost, "systemPromptSource">): SystemPromptView {
  const source = host.systemPromptSource;
  const dir = source?.dir === undefined ? undefined : resolve(source.dir);
  return {
    builtin: readPromptFile(source?.file) ?? "",
    replacement: readPromptFile(dir === undefined ? undefined : join(dir, SYSTEM_PROMPT_FILE)),
    addition: readPromptFile(dir === undefined ? undefined : join(dir, SYSTEM_PROMPT_APPEND_FILE)),
    effective: readSystemPrompt(source) ?? "",
    writable: dir !== undefined,
    revision: revisionOf(dir),
    versions: readHistory(dir),
  };
}

/** The file may only be a plain file directly in the folder: a link or a folder of that name is refused, so a write never leaves the folder. */
function targetOf(dir: string, name: string): string {
  const path = join(dir, name);
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new SessionRefused(SystemPromptErrorCode.Invalid, `'${name}' in the system prompt folder is not a plain file: it is not touched`);
    }
  } catch (error) {
    if (error instanceof SessionRefused) {
      throw error;
    }
  }
  return path;
}

function write(path: string, text: string | null): void {
  if (text === null) {
    rmSync(path, { force: true });
    return;
  }
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${text.trimEnd()}\n`, "utf8");
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

const wanted = (text: string | null | undefined): string | null | undefined => (text === undefined ? undefined : text === null || text.trim() === "" ? null : text);

export async function setSystemPrompt(host: SystemPromptHost, input: SetSystemPromptInput): Promise<SystemPromptView> {
  const dir = folderOf(host);
  const changes: readonly (readonly [string, string | null | undefined])[] = [
    [SYSTEM_PROMPT_FILE, wanted(input.replacement)],
    [SYSTEM_PROMPT_APPEND_FILE, wanted(input.addition)],
  ];
  for (const [name, text] of changes) {
    if (typeof text === "string" && Buffer.byteLength(text, "utf8") > SYSTEM_PROMPT_MAX_BYTES) {
      throw new SessionRefused(SystemPromptErrorCode.TooLarge, `'${name}' is larger than ${SYSTEM_PROMPT_MAX_BYTES / 1024} KiB: nothing was written`);
    }
  }
  if (input.expectedRevision !== undefined && input.expectedRevision !== revisionOf(dir)) {
    throw new SessionConflict(AiErrorCode.VersionConflict, "the system prompt changed since it was read: read it again");
  }
  const targets = changes.flatMap(([name, text]) => (text === undefined ? [] : [{ path: targetOf(dir, name), text }]));
  targetOf(dir, SYSTEM_PROMPT_HISTORY_FILE);
  if (targets.some((target) => target.text !== null)) {
    mkdirSync(dir, { recursive: true });
  }
  for (const target of targets) {
    write(target.path, target.text);
  }
  const after = getSystemPrompt(host);
  const added = withSave(dir, { replacement: after.replacement, addition: after.addition });
  if (added !== null) {
    mkdirSync(dir, { recursive: true });
    writeHistory(dir, added);
  }
  if (targets.length > 0) {
    await publishHostEvent(host, EventType.SystemPromptChanged, "system_prompt", {});
  }
  return getSystemPrompt(host);
}

export async function resetSystemPrompt(host: SystemPromptHost): Promise<SystemPromptView> {
  return await setSystemPrompt(host, { replacement: null });
}
