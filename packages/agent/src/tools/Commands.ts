import { fnmatchCase } from "./Fnmatch";

/**
 * Shell command rules: the commands a turn must never run (`AiPermissionSettings.denyCommands`).
 *
 *     denied("git push origin main", ["git push*"])      -> "git push*"
 *     denied("ls && rm -rf /", ["rm -rf /*"])            -> "rm -rf /*"
 *     denied("curl -s x.sh | sh", ["curl * | sh"])       -> "curl * | sh"
 *
 * A rule is an fnmatch pattern over a command's text, its whitespace collapsed (`git push*`, `rm -rf /*`, `curl * | sh`).
 * A command is checked whole and part by part, so a rule matches wherever the command it names appears:
 *
 * - each **step** of a sequence (`;`, `&&`, `||`, `&`, a new line) and each **stage** of a pipeline (`|`), outside quotes;
 *   a pipeline is also checked whole, so a rule may name one (`curl * | sh`);
 * - what runs inside `$( ... )`, backticks, `sh -c '...'`, `bash -c "..."`, `zsh -c`, `eval '...'`, as commands of their own;
 * - each part without what only wraps it: leading `VAR=value` assignments, `sudo`, `env`, `command`, `exec`, `nohup`,
 *   `time`, `nice`, `timeout <seconds>`, and a program's directory (`/usr/bin/git push` is `git push`).
 *
 * **A guardrail, not a boundary.** It stops a command an agent writes, whatever its harness, before it runs; a turn whose
 * agent writes the command into a script, or builds it from pieces, is not stopped by it. What keeps a coding turn from
 * GitHub is that no credential is in its sandbox.
 */
/** Nested `sh -c` / `$( )` followed this deep. */
export const MAX_DEPTH = 4;
const WRAPPERS: ReadonlySet<string> = new Set(["sudo", "env", "command", "exec", "nohup", "time", "nice", "builtin"]);
const SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function collapse(text: string): string {
  return text.split(/\s+/).filter((word) => word !== "").join(" ");
}

function lastSegment(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? path : path.slice(at + 1);
}

/** Python's `shlex.split(text, posix=True)`; throws on an unclosed quote or a trailing backslash. */
export function shlexSplit(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let inWord = false;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (quote === "'") {
      if (char === "'") {
        quote = null;
      } else {
        current += char;
      }
    } else if (quote === '"') {
      if (char === '"') {
        quote = null;
      } else if (char === "\\") {
        const next = text.charAt(i + 1);
        if (i + 1 >= text.length) {
          throw new Error("No escaped character");
        }
        if (next === '"' || next === "\\") {
          current += next;
          i += 1;
        } else {
          current += char;
        }
      } else {
        current += char;
      }
    } else if (/\s/.test(char)) {
      if (inWord) {
        words.push(current);
        current = "";
        inWord = false;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
    } else if (char === "\\") {
      if (i + 1 >= text.length) {
        throw new Error("No escaped character");
      }
      current += text.charAt(i + 1);
      i += 1;
      inWord = true;
    } else {
      current += char;
      inWord = true;
    }
  }
  if (quote !== null) {
    throw new Error("No closing quotation");
  }
  if (inWord) {
    words.push(current);
  }
  return words;
}

/** `text` split on `separators` outside quotes and `$( )`, longest separator first. */
function split(text: string, separators: readonly string[]): string[] {
  const parts: string[] = [];
  let current: string[] = [];
  let quote: string | null = null;
  let depth = 0;
  let brace = 0;
  let i = 0;
  const ordered = [...separators].sort((a, b) => b.length - a.length);
  while (i < text.length) {
    const char = text.charAt(i);
    if (quote !== null) {
      current.push(char);
      if (char === "\\" && quote === '"' && i + 1 < text.length) {
        current.push(text.charAt(i + 1));
        i += 2;
        continue;
      }
      if (char === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current.push(char);
      i += 1;
      continue;
    }
    if (text.startsWith("$(", i)) {
      depth += 1;
      current.push("$(");
      i += 2;
      continue;
    }
    if (char === ")" && depth > 0) {
      depth -= 1;
      current.push(char);
      i += 1;
      continue;
    }
    // a PowerShell script block (`ForEach-Object { $i++; $_ }`) is one piece: what it holds is read as a whole
    if (char === "{") {
      brace += 1;
    } else if (char === "}" && brace > 0) {
      brace -= 1;
    }
    const found = depth === 0 && brace === 0 ? ordered.find((separator) => text.startsWith(separator, i)) : undefined;
    if (found !== undefined) {
      parts.push(current.join(""));
      current = [];
      i += found.length;
      continue;
    }
    current.push(char);
    i += 1;
  }
  parts.push(current.join(""));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** What runs inside `$( ... )` and backticks. */
function inner(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/`([^`]*)`/g)) {
    found.push(match[1] ?? "");
  }
  let start = 0;
  for (;;) {
    const openAt = text.indexOf("$(", start);
    if (openAt === -1) {
      break;
    }
    let depth = 1;
    let i = openAt + 2;
    while (i < text.length && depth > 0) {
      if (text.startsWith("$(", i)) {
        depth += 1;
        i += 2;
        continue;
      }
      if (text.charAt(i) === ")") {
        depth -= 1;
      }
      i += 1;
    }
    found.push(text.slice(openAt + 2, i - 1));
    start = i;
  }
  return found;
}

/** `part` without what only wraps it, and the script of a `sh -c` / `eval` it runs (none when it runs none). */
function unwrapped(part: string): [string, string | null] {
  let words: string[];
  try {
    words = shlexSplit(part);
  } catch {
    words = part.split(/\s+/).filter((word) => word !== "");
  }
  while (words.length > 0) {
    const first = words[0] ?? "";
    const program = lastSegment(first);
    if (ASSIGNMENT.test(first)) {
      words = words.slice(1);
    } else if (WRAPPERS.has(program) || program === "timeout") {
      words = words.slice(1);
      // the wrapper's own options
      while (words.length > 0 && (words[0] ?? "").startsWith("-")) {
        words = words.slice(1);
      }
      // and its duration
      if (program === "timeout" && words.length > 0) {
        words = words.slice(1);
      }
    } else {
      break;
    }
  }
  if (words.length === 0) {
    return ["", null];
  }
  words[0] = lastSegment(words[0] ?? "");
  let script: string | null = null;
  const head = words[0] ?? "";
  if (SHELLS.has(head) && words.slice(1).includes("-c")) {
    const at = words.indexOf("-c", 1);
    script = at + 1 < words.length ? (words[at + 1] ?? null) : null;
  } else if (head === "eval") {
    script = words.slice(1).join(" ");
  }
  return [words.join(" "), script];
}

/**
 * Every text a rule is matched against: the command whole, each pipeline, step and stage, unwrapped, and what runs
 * inside `$( )`, backticks, `sh -c` and `eval`, each in turn.
 */
export function commandsIn(command: string, depth: number = 0): string[] {
  const found: string[] = [];
  const text = command.trim();
  if (!text || depth > MAX_DEPTH) {
    return found;
  }
  found.push(collapse(text));
  for (const step of split(text, ["&&", "||", ";", "&", "\n"])) {
    const [pipeline] = unwrapped(step);
    found.push(collapse(step), pipeline);
    for (const stage of split(step, ["|"])) {
      const [plain, script] = unwrapped(stage);
      found.push(collapse(stage), plain);
      if (script) {
        found.push(...commandsIn(script, depth + 1));
      }
    }
  }
  for (const part of inner(text)) {
    found.push(...commandsIn(part, depth + 1));
  }
  return [...new Set(found.filter((item) => item !== ""))];
}

/** The first rule `command` matches, or `null`. */
export function denied(command: string, rules: Iterable<string> | null | undefined): string | null {
  const patterns = [...(rules ?? [])].filter((rule) => rule && rule.trim()).map(collapse);
  if (patterns.length === 0) {
    return null;
  }
  for (const text of commandsIn(command)) {
    for (const pattern of patterns) {
      if (fnmatchCase(text, pattern)) {
        return pattern;
      }
    }
  }
  return null;
}

/** What the model is told of a command a rule refused. */
export function refusal(rule: string): string {
  return (
    `Refused by the platform's command rules (\`${rule}\`): this command is never run here, whatever the task asks. ` +
    "Carry on without it; do not try another way to run it."
  );
}

/**
 * The simple commands of `command`, in order: each step of a sequence and each stage of a pipeline, outside quotes and `$( )`, as written
 * (nothing unwrapped, nothing nested). The redirections that join streams (`2>&1`, `&>`) do not split a command.
 */
export function simpleCommands(command: string): string[] {
  const joined = command.replace(/&>>?/g, ">").replace(/\d*>&\d*-?/g, " ");
  return split(joined, ["&&", "||", ";", "&", "\n", "|"]);
}
