/**
 * The two pattern languages a model writes, compiled once for every caller: a glob over paths and a regular expression over
 * text. The history search (`sessions/search/Glob.ts`, `Grep.ts`) and the file tools (`glob`, `grep` in
 * `agent/tools/FileSearch.ts`) share these, so the limits and the refusal codes are the same everywhere.
 *
 * A refusal is a `PatternError` with the code the callers already speak: `invalid_input`, `pattern_too_long`, `bad_pattern`.
 *
 * The glob: `*` is any run of characters but `/`, `**` any run at all, `?` one character but `/`, `{a,b}` either. Case
 * matters; nothing else is special. With `globstar`, a `**` followed by `/` also matches no folder at all (`**` + `/*.cs`
 * finds `a.cs` as well as `x/y/a.cs`), as a shell does.
 */

import { AiErrorCode } from "./ErrorCodes";

/** The longest glob a search takes. */
export const GLOB_MAX = 200;
/** The longest regular expression a search takes. */
export const GREP_MAX_PATTERN = 200;

export class PatternError extends Error {
  constructor(
    readonly code: typeof AiErrorCode.InvalidInput | "pattern_too_long" | "bad_pattern",
    message: string,
    readonly detail: Readonly<Record<string, unknown>> | null = null,
  ) {
    super(message);
    this.name = "PatternError";
  }
}

const escapeChar = (char: string): string => char.replace(/[.+^$()|[\]\{}*?]/g, "\$&");

/** The glob as a regular expression over a whole path. */
export function globToRegExp(glob: string | null | undefined, options: { readonly globstar?: boolean } = {}): RegExp {
  if (glob === null || glob === undefined || glob === "") {
    throw new PatternError(AiErrorCode.InvalidInput, "glob needs a glob");
  }
  if (glob.length > GLOB_MAX) {
    throw new PatternError("pattern_too_long", `the glob is ${glob.length} characters; at most ${GLOB_MAX}`, { max: GLOB_MAX });
  }
  let out = "";
  let depth = 0;
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] as string;
    if (char === "*") {
      if (glob[index + 1] === "*") {
        if (options.globstar === true && glob[index + 2] === "/") {
          out += "(?:.*/)?";
          index += 2;
        } else {
          out += ".*";
          index += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else if (char === "{") {
      depth += 1;
      out += "(?:";
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      out += ")";
    } else if (char === "," && depth > 0) {
      out += "|";
    } else {
      out += escapeChar(char);
    }
  }
  if (depth !== 0) {
    throw new PatternError("bad_pattern", "the glob has an unclosed {");
  }
  return new RegExp(`^${out}$`);
}

/** The pattern as JavaScript compiles it, with `flags` (the history search is case-insensitive). */
export function compileRegex(pattern: string | null | undefined, flags: string = "i"): RegExp {
  if (pattern === null || pattern === undefined || pattern === "") {
    throw new PatternError(AiErrorCode.InvalidInput, "grep needs a pattern");
  }
  if (pattern.length > GREP_MAX_PATTERN) {
    throw new PatternError("pattern_too_long", `the pattern is ${pattern.length} characters; at most ${GREP_MAX_PATTERN}`, {
      max: GREP_MAX_PATTERN,
    });
  }
  try {
    return new RegExp(pattern, flags);
  } catch (error) {
    throw new PatternError("bad_pattern", `the pattern is not a regular expression: ${(error as Error).message}`);
  }
}
