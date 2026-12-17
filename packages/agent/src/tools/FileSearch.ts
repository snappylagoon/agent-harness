import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";

import { z } from "zod";

import { PatternError, compileRegex, globToRegExp } from "@agent-harness/core";
import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool } from "./BuiltinNames";
import { SKIPPED, holdsSecrets, posix } from "./FilePaths";
import type { Workspace } from "./FilePaths";
import { AiToolFailure } from "./Local";
import type { AiToolContext, LocalRuntime } from "./Local";

/**
 * `glob` and `grep`: find files by name and search their text, inside the working folder. Both only read, so neither is asked about.
 *
 * - **One matcher.** Patterns compile through `core/PatternSearch.ts`, the compilers the history search uses: the same length caps and
 *   the same refusals (`pattern_too_long`, `bad_pattern`, `invalid_input`). A glob here also lets a leading-folder `**` + `/` match no
 *   folder, so `**` + `/*.cs` finds a file at the top too.
 * - **Same guard.** The start `path` goes through the folder's `inside()`; the walk follows no link (a link is neither a file nor a
 *   folder to it), so nothing outside is reached.
 * - **Ignored folders.** `node_modules`, `.git`, `bin`, `obj`, `dist` and the like are not entered. They are skipped below the start
 *   path only: a `path` that is one of them, or inside one, is searched.
 * - **Bounded.** `glob` returns at most `GLOB_MAX_RESULTS` paths, sorted by name (case-blind), saying how many matched. `grep` skips
 *   a binary file (a NUL byte, or not UTF-8) and one over `GREP_MAX_FILE_BYTES`, cuts a long line at `GREP_LINE_CHARS`, stops at
 *   `max_results` matches, and stops at a time budget with the partial result and `timed_out`. A pattern that repeats a repeated
 *   group (the shape that backtracks without end) is refused. A single match in progress cannot be interrupted: the budget is
 *   checked between lines and files, and a line is only matched up to `GREP_MATCH_CHARS` characters.
 */

export const GLOB_MAX_RESULTS = 500;
export const GREP_MAX_RESULTS = 500;
export const GREP_DEFAULT_RESULTS = 100;
export const GREP_MAX_FILE_BYTES = 1_000_000;
export const GREP_LINE_CHARS = 300;
/** The most of one line a pattern is run over. */
const GREP_MATCH_CHARS = 5_000;
export const GREP_BUDGET_MS = 5_000;
/** The most files a walk visits. */
export const WALK_MAX_FILES = 20_000;

/** Not entered below the start path: what `file_read` op `list` skips, and the build output folders. */
export const SEARCH_SKIPPED: ReadonlySet<string> = new Set([...SKIPPED, "bin", "obj", "dist"]);

/** A pattern that puts an unbounded repeat inside a group that is itself repeated, `(a+)+`: the shape that backtracks without end. */
const NESTED_REPEAT = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})/;

export type FileSearchOptions = {
  /** The time a `grep` may run, in milliseconds. */
  readonly budgetMs?: number;
  /** Milliseconds, monotonic; a test gives its own. */
  readonly now?: () => number;
};

function failed(error: unknown): never {
  if (error instanceof PatternError) {
    throw new AiToolFailure(AiToolErrorKind.Input, error.code, error.message);
  }
  throw error;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function byName(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
}

type Walked = { files: number; capped: boolean };

/** A walk gives the event loop a turn after this many files, so a big folder does not stall the host's API. */
export const WALK_YIELD_FILES = 200;

const yieldToLoop = async (): Promise<void> => await new Promise<void>((resolve) => setImmediate(resolve));

/** The files below `start`, by name, never through a link and never into an ignored folder; stops at `WALK_MAX_FILES`. */
async function* walk(start: string, counted: Walked): AsyncGenerator<string> {
  const entries = (await readdir(start, { withFileTypes: true })).sort((a, b) => byName(a.name, b.name));
  for (const entry of entries) {
    if (counted.capped) {
      return;
    }
    const full = join(start, entry.name);
    if (entry.isDirectory()) {
      if (!SEARCH_SKIPPED.has(entry.name)) {
        yield* walk(full, counted);
      }
    } else if (entry.isFile()) {
      counted.files += 1;
      if (counted.files > WALK_MAX_FILES) {
        counted.capped = true;
        return;
      }
      if (counted.files % WALK_YIELD_FILES === 0) {
        await yieldToLoop();
      }
      yield full;
    }
  }
}

function lineText(line: string): string {
  return line.length > GREP_LINE_CHARS ? `${line.slice(0, GREP_LINE_CHARS)}… [line cut, ${line.length} characters]` : line;
}

/** The text of a file, or null when it is binary (a NUL byte, not UTF-8) or too large. */
async function textOf(file: string): Promise<string | null> {
  try {
    if ((await stat(file)).size > GREP_MAX_FILE_BYTES) {
      return null;
    }
    const bytes = await readFile(file);
    return bytes.includes(0) ? null : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Register `glob` and `grep` on `runtime`; `workspaceOf` gives the working folder of a call. */
export function registerFileSearch(
  runtime: LocalRuntime,
  workspaceOf: (context: AiToolContext) => Workspace,
  options: FileSearchOptions = {},
  serving: ReadonlySet<string> = new Set([BuiltinTool.Glob, BuiltinTool.Grep]),
): void {
  const budgetMs = options.budgetMs ?? GREP_BUDGET_MS;
  const now = options.now ?? ((): number => performance.now());

  if (serving.has(BuiltinTool.Glob)) {
    runtime.tool({
      name: BuiltinTool.Glob,
      description:
        "Find files in your working folder by glob, such as `**/*.cs` or `src/*.ts` (`*` is any run but `/`, `**` any run at all, " +
        "`?` one character, `{a,b}` either). `path` is a subfolder to search from; the pattern matches the path below it. Returns " +
        "paths relative to the working folder, sorted by name. node_modules, .git, bin, obj and dist are skipped.",
      input: z.object({ pattern: z.string(), path: z.string().default(".") }),
      access: AiToolAccess.Read,
      run: async ({ pattern, path }, context) => {
        const workspace = workspaceOf(context);
        const start = workspace.inside(path);
        if (!(await isDirectory(start))) {
          throw new AiToolFailure(AiToolErrorKind.Input, "not_a_folder", `'${path}' is not a folder`);
        }
        let matcher: RegExp;
        try {
          matcher = globToRegExp(pattern, { globstar: true });
        } catch (error) {
          return failed(error);
        }
        const counted: Walked = { files: 0, capped: false };
        const found: string[] = [];
        let total = 0;
        for await (const file of walk(start, counted)) {
          if (!matcher.test(posix(relative(start, file)))) {
            continue;
          }
          total += 1;
          if (found.length < GLOB_MAX_RESULTS) {
            found.push(workspace.relativePath(file));
          }
        }
        if (total === 0) {
          return counted.capped ? `(no match in the first ${WALK_MAX_FILES} files)` : "(no match)";
        }
        const notes: string[] = [];
        if (total > found.length) {
          notes.push(`truncated: ${found.length} of ${total} matches shown`);
        }
        if (counted.capped) {
          notes.push(`only the first ${WALK_MAX_FILES} files were looked at`);
        }
        return [...found, ...notes.map((note) => `(${note})`)].join("\n");
      },
    });

  }

  if (serving.has(BuiltinTool.Grep)) {
    runtime.tool({
      name: BuiltinTool.Grep,
      description:
        "Search the text of the files in your working folder with a regular expression (JavaScript syntax). `path` is a subfolder or " +
        "one file; `glob` limits the files by name (`*.cs`, or `src/**/*.ts`); `context_lines` (0-5) adds lines around each match; " +
        "`output` is `content` (path:line:text), `files` (names only) or `count`. Skips binary and large files, and node_modules, " +
        ".git, bin, obj and dist. Stops at `max_results` (default 100, at most 500) or after a few seconds, and says so.",
      input: z.object({
        pattern: z.string(),
        path: z.string().default("."),
        glob: z.string().optional(),
        ignore_case: z.boolean().default(false),
        context_lines: z.number().int().min(0).max(5).default(0),
        max_results: z.number().int().min(1).default(GREP_DEFAULT_RESULTS),
        output: z.enum(["content", "files", "count"]).default("content"),
      }),
      access: AiToolAccess.Read,
      run: async ({ pattern, path, glob, ignore_case: ignoreCase, context_lines: contextLines, max_results: wanted, output }, context) => {
        const workspace = workspaceOf(context);
        const start = workspace.inside(path);
        let regex: RegExp;
        let filter: RegExp | null = null;
        try {
          regex = compileRegex(pattern, ignoreCase ? "i" : "");
          filter = glob === undefined ? null : globToRegExp(glob, { globstar: true });
        } catch (error) {
          return failed(error);
        }
        if (NESTED_REPEAT.test(pattern)) {
          throw new AiToolFailure(
            AiToolErrorKind.Input,
            "bad_pattern",
            "the pattern repeats a repeated group, which can run without end; write it without the nesting",
          );
        }
        const limit = Math.min(wanted, GREP_MAX_RESULTS);
        const single = !(await isDirectory(start));
        const counted: Walked = { files: 0, capped: false };
        const files = single ? (async function* (): AsyncGenerator<string> { yield start; })() : walk(start, counted);
        const lines: string[] = [];
        const perFile: [string, number][] = [];
        let matches = 0;
        let skipped = 0;
        let cut = 0;
        let truncated = false;
        let timedOut = false;
        const began = now();
        for await (const file of files) {
          if (now() - began > budgetMs) {
            timedOut = true;
            break;
          }
          const name = workspace.relativePath(file);
          if (holdsSecrets(workspace.insideRoot(file))) {
            continue;
          }
          if (filter !== null && !single) {
            // a glob with a folder in it is matched against the path below the start; one without, against the name
            const subject = glob?.includes("/") === true ? posix(relative(start, file)) : basename(file);
            if (!filter.test(subject)) {
              continue;
            }
          }
          const text = await textOf(file);
          if (text === null) {
            skipped += 1;
            continue;
          }
          const rows = text.split(/\r?\n/);
          const hits: number[] = [];
          for (let index = 0; index < rows.length; index += 1) {
            if (index % 2000 === 1999 && now() - began > budgetMs) {
              timedOut = true;
              break;
            }
            const row = rows[index] as string;
            if (regex.test(row.length > GREP_MATCH_CHARS ? row.slice(0, GREP_MATCH_CHARS) : row)) {
              hits.push(index);
              if (matches + hits.length >= limit) {
                truncated = true;
                break;
              }
            }
          }
          if (hits.length > 0) {
            matches += hits.length;
            perFile.push([name, hits.length]);
            if (output === "content") {
              let printed = -1;
              for (const hit of hits) {
                const from = Math.max(hit - contextLines, printed + 1);
                const to = Math.min(hit + contextLines, rows.length - 1);
                if (contextLines > 0 && printed >= 0 && from > printed + 1) {
                  lines.push("--");
                }
                for (let index = from; index <= to; index += 1) {
                  const row = rows[index] as string;
                  cut += row.length > GREP_LINE_CHARS ? 1 : 0;
                  const mark = index === hit ? ":" : "-";
                  lines.push(`${name}${mark}${index + 1}${mark}${lineText(row)}`);
                }
                printed = to;
              }
            }
          }
          if (truncated || timedOut) {
            break;
          }
        }
        const notes: string[] = [];
        if (truncated) {
          notes.push(`stopped at ${limit} matches; narrow the pattern, path or glob`);
        }
        if (timedOut) {
          notes.push(`timed_out: stopped after ${Math.round(budgetMs / 1000)} s; the results are partial`);
        }
        if (counted.capped) {
          notes.push(`only the first ${WALK_MAX_FILES} files were looked at`);
        }
        if (skipped > 0) {
          notes.push(`${skipped} binary or large file${skipped === 1 ? "" : "s"} skipped`);
        }
        if (cut > 0) {
          notes.push(`${cut} long line${cut === 1 ? "" : "s"} cut at ${GREP_LINE_CHARS} characters`);
        }
        let body: string[];
        if (output === "files") {
          body = perFile.map(([name]) => name);
        } else if (output === "count") {
          body = perFile.map(([name, count]) => `${name}:${count}`);
          if (perFile.length > 0) {
            body.push(`total: ${matches} in ${perFile.length} file${perFile.length === 1 ? "" : "s"}`);
          }
        } else {
          body = lines;
        }
        return [...(body.length > 0 ? body : ["(no match)"]), ...notes.map((note) => `(${note})`)].join("\n");
      },
    });
  }
}
