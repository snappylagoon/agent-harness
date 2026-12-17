import type { WriteGate } from "./WriterGate";
import { chmod, readFile, rename, rm, stat as statOf, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { z } from "zod";

import { newId } from "@agent-harness/core";
import { shown } from "@agent-harness/core";
import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool } from "./BuiltinNames";
import type { Workspace } from "./FilePaths";
import { AiToolFailure } from "./Local";
import type { AiToolContext, LocalRuntime } from "./Local";

/**
 * `edit_file`: a precise string replacement in an existing UTF-8 text file of the working folder.
 *
 * The contract, so a model can rely on it:
 *
 * - the file must exist (`not_found`: use `write_file` to create one) and be a UTF-8 text file with no NUL (`not_text`), at most
 *   `EDIT_MAX_BYTES` (`too_large`);
 * - `old_text` is not empty (`empty_old_text`) and differs from `new_text` (`no_change`); `new_text` may be empty, which deletes;
 * - `old_text` occurs exactly once, else `no_match` (with a hint) or `ambiguous` (with the count and a request for more context),
 *   unless `replace_all`, which replaces every occurrence;
 * - line endings are kept: a file that uses CRLF throughout is matched and written in CRLF whichever the model typed; a
 *   byte order mark and the trailing newline (or its absence) are kept as they were;
 * - the write is atomic (a temporary file in the same folder, renamed over the file);
 * - it answers `edited <path>: <n> replacement(s)` and a short unified-diff-like preview, capped.
 *
 * It is a write tool: the same access, so the same approval, as `write_file`.
 */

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

/** Register `edit_file` on `runtime`; `workspaceOf` gives the working folder of a call. */
/** The errors Windows gives when another process (a scanner, an indexer, an editor) holds a file for a moment. */
const LOCKED: ReadonlySet<string> = new Set(["EPERM", "EBUSY", "EACCES"]);
const WAITS_MS = [15, 30, 60, 120, 240] as const;

/** What `replaceFile` needs of the file system: injectable, so the retry rule is tested without a real lock. */
export type ReplaceOps = {
  readonly rename: (from: string, to: string) => void | Promise<void>;
  readonly write: (path: string, text: string) => void | Promise<void>;
  readonly sleep: (ms: number) => void | Promise<void>;
};

const REAL_OPS: ReplaceOps = {
  rename,
  write: async (path, text) => await writeFile(path, text, "utf-8"),
  // a wait that leaves the event loop free (the sync wait it replaces stalled the whole host)
  sleep: async (ms) => await new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/**
 * Put `text` in `target` by renaming the finished temporary file over it (atomic). A rename over an existing file can fail on Windows
 * while something else briefly holds the target: it is tried again after short waits, and when the lock stays, the text is written
 * into the file itself (no longer atomic, but the edit is not lost). Any other error is raised as it is.
 */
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

export function registerEditFile(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, gate: WriteGate = () => undefined): void {
  runtime.tool({
    name: BuiltinTool.EditFile,
    description:
      "Replace text in an existing UTF-8 file of your working folder. `old_text` must match exactly once (add surrounding " +
      "lines to make it unique) unless `replace_all` is true; `new_text` may be empty to delete. To create a file use " +
      "write_file. Active permissions, explicit rules and safety guards decide approval.",
    input: z.object({
      path: z.string(),
      old_text: z.string(),
      new_text: z.string(),
      replace_all: z.boolean().default(false),
    }),
    access: AiToolAccess.Delete,
    run: async ({ path, old_text: oldRaw, new_text: newRaw, replace_all: replaceAll }, context) => {
      gate(context);
      const workspace = workspaceOf(context);
      const file = workspace.inside(path);
      let stat;
      try {
        stat = await statOf(file);
      } catch {
        stat = null;
      }
      if (stat === null || !stat.isFile()) {
        throw new AiToolFailure(AiToolErrorKind.Input, "not_found", `'${path}' is not an existing file; use write_file to create it`);
      }
      if (stat.size > EDIT_MAX_BYTES) {
        throw new AiToolFailure(AiToolErrorKind.Input, "too_large", `'${path}' is ${stat.size} bytes; edit_file takes at most ${EDIT_MAX_BYTES}`);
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
      // a CRLF file is matched in LF, which is what a model types, and written back in CRLF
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
    },
  });
}
