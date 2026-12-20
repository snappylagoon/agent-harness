import { fnmatchCase } from "./Fnmatch";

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
      while (words.length > 0 && (words[0] ?? "").startsWith("-")) {
        words = words.slice(1);
      }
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

export function refusal(rule: string): string {
  return (
    `Refused by the platform's command rules (\`${rule}\`): this command is never run here, whatever the task asks. ` +
    "Carry on without it; do not try another way to run it."
  );
}

export function simpleCommands(command: string): string[] {
  const joined = command.replace(/&>>?/g, ">").replace(/\d*>&\d*-?/g, " ");
  return split(joined, ["&&", "||", ";", "&", "\n", "|"]);
}
