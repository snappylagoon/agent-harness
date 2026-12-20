import { chmod, readFile, rename, rm, stat as statOf, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { z } from "zod";

import { newId } from "@agent-harness/core";
import { shown } from "@agent-harness/core";
import { AiToolErrorKind } from "./Contract";
import type { Workspace } from "./FilePaths";
import { AiToolFailure } from "./Local";


export const EDIT_MAX_BYTES = 2_000_000;
const PREVIEW_CHARS = 1_500;
const PREVIEW_CHANGES = 3;

type Eol = "lf" | "crlf" | "mixed";

function eolOf(text: string): Eol {
  if (!text.includes("\r\n")) {
    return "lf";
  }
  return text.replaceAll("\r\n", "").includes("\n") ? "mixed" : "crlf";
}

function occurrences(text: string, needle: string): number[] {
  const at: number[] = [];
  let from = 0;
  for (;;) {
    const found = text.indexOf(needle, from);
    if (found < 0) {
      return at;
    }
    at.push(found);
    from = found + needle.length;
  }
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < index; i = text.indexOf("\n", i + 1)) {
    line += 1;
  }
  return line;
}

function preview(text: string, at: readonly number[], oldText: string, newText: string): string {
  const out: string[] = [];
  for (const index of at.slice(0, PREVIEW_CHANGES)) {
    out.push(`@@ line ${lineOf(text, index)} @@`);
    for (const line of oldText.split("\n")) {
      out.push(`- ${line}`);
    }
    if (newText !== "") {
      for (const line of newText.split("\n")) {
        out.push(`+ ${line}`);
      }
    }
  }
  if (at.length > PREVIEW_CHANGES) {
    out.push(`... and ${at.length - PREVIEW_CHANGES} more`);
  }
  return shown(out.join("\n"), PREVIEW_CHARS);
}

const LOCKED: ReadonlySet<string> = new Set(["EPERM", "EBUSY", "EACCES"]);
const WAITS_MS = [15, 30, 60, 120, 240] as const;

export type ReplaceOps = {
  readonly rename: (from: string, to: string) => void | Promise<void>;
  readonly write: (path: string, text: string) => void | Promise<void>;
  readonly sleep: (ms: number) => void | Promise<void>;
};

const REAL_OPS: ReplaceOps = {
  rename,
  write: (path, text) => writeFile(path, text, "utf-8"),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
};

export async function replaceFile(temporary: string, target: string, text: string, ops: ReplaceOps = REAL_OPS): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await ops.rename(temporary, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === undefined || !LOCKED.has(code)) {
        throw error;
      }
      const wait = WAITS_MS[attempt];
      if (wait === undefined) {
        await ops.write(target, text);
        return;
      }
      await ops.sleep(wait);
    }
  }
}

export const EditSchema = z.strictObject({
  path: z.string(),
  old_text: z.string(),
  new_text: z.string(),
  replace_all: z.boolean().default(false),
});

export async function runEdit(workspace: Workspace, { path, old_text: oldRaw, new_text: newRaw, replace_all: replaceAll }: z.output<typeof EditSchema>): Promise<string> {
  const file = workspace.inside(path);
  let stat: Awaited<ReturnType<typeof statOf>> | null;
  try {
    stat = await statOf(file);
  } catch {
    stat = null;
  }
  if (stat === null || !stat.isFile()) {
    throw new AiToolFailure(AiToolErrorKind.Input, "not_found", `'${path}' is not an existing file; use file_write op write to create it`);
  }
  if (stat.size > EDIT_MAX_BYTES) {
    throw new AiToolFailure(AiToolErrorKind.Input, "too_large", `'${path}' is ${stat.size} bytes; file_write op edit takes at most ${EDIT_MAX_BYTES}`);
  }
  if (oldRaw === "") {
    throw new AiToolFailure(AiToolErrorKind.Input, "empty_old_text", "old_text is empty; give the text to replace");
  }
  if (oldRaw === newRaw) {
    throw new AiToolFailure(AiToolErrorKind.Input, "no_change", "old_text and new_text are the same; nothing to change");
  }
  const bytes = await readFile(file);
  let original: string;
  try {
    if (bytes.includes(0)) {
      throw new Error("NUL");
    }
    original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new AiToolFailure(AiToolErrorKind.Input, "not_text", `'${path}' is not UTF-8 text`);
  }
  const crlf = eolOf(original) === "crlf";
  const text = crlf ? original.replaceAll("\r\n", "\n") : original;
  const oldText = crlf ? oldRaw.replaceAll("\r\n", "\n") : oldRaw;
  const newText = crlf ? newRaw.replaceAll("\r\n", "\n") : newRaw;
  const at = occurrences(text, oldText);
  if (at.length === 0) {
    throw new AiToolFailure(
      AiToolErrorKind.Input,
      "no_match",
      `old_text was not found in '${path}'; it must match exactly, whitespace and line breaks included. Read the file and copy the text`,
    );
  }
  if (at.length > 1 && !replaceAll) {
    throw new AiToolFailure(
      AiToolErrorKind.Input,
      "ambiguous",
      `old_text occurs ${at.length} times in '${path}'; add more surrounding context to make it unique, or pass replace_all=true`,
    );
  }
  const edited = replaceAll ? text.split(oldText).join(newText) : text.slice(0, at[0]) + newText + text.slice((at[0] as number) + oldText.length);
  const out = crlf ? edited.replaceAll("\n", "\r\n") : edited;
  const temporary = join(dirname(file), `.${basename(file)}.${newId().slice(0, 8)}.tmp`);
  try {
    await writeFile(temporary, out, "utf-8");
    await chmod(temporary, stat.mode & 0o777);
    await replaceFile(temporary, file, out);
  } finally {
    await rm(temporary, { force: true });
  }
  const count = replaceAll ? at.length : 1;
  return `edited ${workspace.relativePath(file)}: ${count} replacement${count === 1 ? "" : "s"}\n${preview(text, at, oldText, newText)}`;
}
