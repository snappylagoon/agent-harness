
import { AiErrorCode } from "./ErrorCodes";

export const GLOB_MAX = 200;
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
