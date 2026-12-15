import { relative, resolve } from "node:path";

import { holdsSecrets, isInside, posix, resolveReal } from "./FilePaths";
import { classifyCommand } from "./ShellRisk";
import { DISCARD_TARGETS, SAFE_PROGRAMS } from "./ShellRules";
import type { ShellKind } from "./Shell";

/**
 * "Accept edits" for the `bash` tool: does a command only write inside the session's folder? (decision D16 of the FreeHand adoption plan)
 *
 * The `allow` entry that switches the rule on. `bashUnasked` (`Bash.ts`) reads it from the call's permissions; an old client's "Accept edits" mode wrote it (the app no longer offers that mode); the engine still honours it.
 */
export const BASH_INSIDE_FOLDER = "bash:inside_folder";

/**
 * Whether `command` has at least one write and **every** write target resolves, from the text alone, to a path inside the real `root` that is
 * not a place of secrets: a redirect (`>`, `>>`), `tee`, `sed -i`, the operands of `mv`/`cp`/`rm`/`mkdir`/`touch`, the paths of `Set-Content`,
 * `Add-Content`, `Out-File`, `New-Item`, `Remove-Item`, `Move-Item`, `Copy-Item`. Relative paths are `cwd`'s (the folder the command starts in, `root` by default).
 *
 * It is conservative and static; anything it cannot read, it refuses (the call is asked about, as before): a variable or `~` in a path, a subshell, a
 * substitution, a group or script block, `cd`, a program that is neither a reader nor a known writer (so `curl`, an install, `git`, `python` all fail),
 * the folder itself as a target (`rm -r .`), a path out of the folder (`..`), a `.git` folder, an unclosed quote. A guardrail, not a sandbox: it
 * judges what the command says, and the F6a snapshot is the undo.
 */
export function writesInsideFolder(command: string, root: string, shell: ShellKind, cwd: string = root): boolean {
  const text = command.replaceAll("\r\n", "\n").trim();
  if (text === "" || text.length > 4000 || text.includes("\0")) {
    return false;
  }
  const stripped = withoutBodies(text);
  if (stripped === null) {
    return false;
  }
  const segments = tokenize(stripped, shell);
  if (segments === null) {
    return false;
  }
  const rootReal = resolveReal(root);
  const base = resolve(cwd);
  if (!isInside(rootReal, resolveReal(base))) {
    return false;
  }
  const targets: string[] = [];
  for (const segment of segments) {
    const found = segmentTargets(segment, shell);
    if (found === null) {
      return false;
    }
    targets.push(...found);
  }
  return targets.length > 0 && targets.every((target) => insideRoot(target, rootReal, base));
}

type Word = { readonly text: string; readonly raw: string; readonly quoted: boolean };
type Segment = { readonly words: readonly Word[]; readonly redirects: readonly string[] };

/** The text with here-documents and here-strings reduced to a placeholder, or `null` when the body is expanded (a `$` or backtick in it). */
function withoutBodies(text: string): string | null {
  let bad = false;
  const shellDoc = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/g;
  const noDoc = text.replace(shellDoc, (_all, quote: string, _tag: string, rest: string, body: string) => {
    bad = bad || (quote === "" && /[$`]/.test(body));
    return rest;
  });
  const hereString = /@(['"])[ \t]*\n([\s\S]*?)\n\1@/g;
  const noString = noDoc.replace(hereString, (_all, quote: string, body: string) => {
    bad = bad || (quote === '"' && /[$`]/.test(body));
    return "'_'";
  });
  return bad ? null : noString;
}

/** Split into simple commands and read their words and redirects; `null` for anything not plainly readable. */
function tokenize(text: string, shell: ShellKind): Segment[] | null {
  const literalSlash = shell === "pwsh" || shell === "powershell" || shell === "cmd";
  const segments: Segment[] = [];
  let words: Word[] = [];
  let redirects: string[] = [];
  let text1 = "";
  let raw = "";
  let expand = "";
  let quoted = false;
  let active = false;
  let target: "write" | "read" | null = null;
  let quote: string | null = null;

  const endWord = (): boolean => {
    if (!active) {
      return true;
    }
    const startsHome = expand.startsWith("~");
    const variable = /\$/.test(expand) && expand !== "$null";
    if (startsHome || variable || /%[^%\s]+%/.test(expand)) {
      return false;
    }
    if (target === "write") {
      redirects.push(text1);
    } else if (target === null) {
      words.push({ text: text1, raw, quoted });
    }
    target = null;
    text1 = "";
    raw = "";
    expand = "";
    quoted = false;
    active = false;
    return true;
  };
  const endSegment = (): boolean => {
    if (!endWord() || target !== null) {
      return false;
    }
    if (words.length > 0 || redirects.length > 0) {
      segments.push({ words, redirects });
    }
    words = [];
    redirects = [];
    return true;
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    const next = text.charAt(i + 1);
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else if (quote === '"' && (char === "`" || char === "$")) {
        return null;
      } else {
        text1 += char;
        if (quote === '"') {
          expand += char;
        }
      }
      raw += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      quoted = true;
      active = true;
      raw += char;
      continue;
    }
    if (char === " " || char === "\t") {
      if (!endWord()) {
        return null;
      }
      continue;
    }
    if (char === "\n" || char === ";") {
      if (!endSegment()) {
        return null;
      }
      continue;
    }
    if (char === "|") {
      if (!endSegment()) {
        return null;
      }
      i += next === "|" ? 1 : 0;
      continue;
    }
    if (char === "&" && next !== ">") {
      if (!endSegment()) {
        return null;
      }
      i += next === "&" ? 1 : 0;
      continue;
    }
    if (char === ">" || (char === "&" && next === ">")) {
      // a leading file descriptor (`2>`) belongs to the redirect, not to a word
      if (active && /^\d+$/.test(text1) && !quoted) {
        text1 = "";
        raw = "";
        expand = "";
        active = false;
      } else if (!endWord()) {
        return null;
      }
      if (target !== null) {
        return null;
      }
      i += char === "&" ? 1 : 0;
      if (text.charAt(i + 1) === ">") {
        i += 1;
      }
      if (text.charAt(i + 1) === "|") {
        i += 1;
      }
      if (text.charAt(i + 1) === "&" && /[\d-]/.test(text.charAt(i + 2))) {
        // `2>&1`: joins streams, writes no file
        i += 2;
        continue;
      }
      target = "write";
      continue;
    }
    if (char === "<") {
      if (next === "<" || next === "(") {
        return null;
      }
      if (!endWord() || target !== null) {
        return null;
      }
      target = "read";
      continue;
    }
    if (char === "(" || char === ")" || char === "{" || char === "}" || char === "`" || char === "@" || char === "#" || (char === "^" && shell === "cmd")) {
      return null;
    }
    active = true;
    raw += char;
    if (char === "\\" && !literalSlash) {
      if (i + 1 >= text.length) {
        return null;
      }
      i += 1;
      text1 += text.charAt(i);
      expand += text.charAt(i);
      raw += text.charAt(i);
      continue;
    }
    text1 += char;
    expand += char;
  }
  if (quote !== null || !endSegment()) {
    return null;
  }
  return segments;
}

const DIRECTORY_CHANGERS: ReadonlySet<string> = new Set(["cd", "chdir", "pushd", "popd", "set-location", "sl"]);
/** Readers that only shape a pipeline (the SAFE list has the rest). */
const FILTERS: ReadonlySet<string> = new Set(["select-object", "sort-object", "out-string", "format-list", "format-table", "printf"]);

type Cmdlet = {
  readonly paths: readonly string[];
  readonly valued: readonly string[];
  readonly switches: readonly string[];
  /** What each positional word is, in order: a path, or something else; the words beyond are paths. */
  readonly positional: readonly ("path" | "other")[];
};

const CONTENT: Cmdlet = { paths: ["path", "literalpath"], valued: ["value", "encoding", "filter", "include", "exclude", "stream"], switches: ["force", "nonewline", "passthru", "whatif", "confirm"], positional: ["path", "other"] };
const CMDLETS: Readonly<Record<string, Cmdlet>> = {
  "remove-item": { paths: ["path", "literalpath"], valued: ["include", "exclude", "filter", "stream"], switches: ["recurse", "force", "whatif", "confirm"], positional: ["path"] },
  "set-content": CONTENT,
  "add-content": CONTENT,
  "out-file": { paths: ["filepath", "path", "literalpath"], valued: ["encoding", "width"], switches: ["append", "force", "noclobber", "nonewline"], positional: ["path", "other"] },
  "new-item": { paths: ["path", "name"], valued: ["itemtype", "type", "value"], switches: ["force"], positional: ["path", "other", "other"] },
  "make-folder": { paths: ["path", "name"], valued: [], switches: ["force"], positional: [] },
  "move-item": { paths: ["path", "literalpath", "destination"], valued: ["include", "exclude", "filter"], switches: ["force", "passthru", "whatif", "confirm"], positional: ["path", "path"] },
  "copy-item": { paths: ["path", "literalpath", "destination"], valued: ["include", "exclude", "filter"], switches: ["force", "recurse", "passthru", "container", "whatif", "confirm"], positional: ["path", "path"] },
  "rename-item": { paths: ["path", "literalpath", "newname"], valued: [], switches: ["force", "passthru"], positional: ["path", "path"] },
  "clear-content": { paths: ["path", "literalpath"], valued: [], switches: ["force"], positional: ["path"] },
};

const CMDLET_ALIASES: Readonly<Record<string, string>> = {
  rm: "remove-item", ri: "remove-item", del: "remove-item", erase: "remove-item", rd: "remove-item", rmdir: "remove-item",
  sc: "set-content", ac: "add-content", ni: "new-item", md: "make-folder", mkdir: "make-folder",
  mv: "move-item", mi: "move-item", move: "move-item", cp: "copy-item", cpi: "copy-item", copy: "copy-item", ren: "rename-item", rni: "rename-item", clc: "clear-content",
};

/** The write targets of one command, or `null` when it is not a reader or a writer this file knows. */
function segmentTargets(segment: Segment, shell: ShellKind): string[] | null {
  const targets = segment.redirects.filter((one) => !DISCARD_TARGETS.test(one));
  const [head, ...args] = segment.words;
  if (head === undefined) {
    return targets;
  }
  if (head.quoted && args.length === 0) {
    // a string as the first stage of a pipeline: `"text" | Out-File x`
    return targets;
  }
  const name = head.text.toLowerCase().replace(/\.exe$/, "");
  if (head.quoted || /[\\/]/.test(name) || DIRECTORY_CHANGERS.has(name)) {
    return null;
  }
  const powershell = shell === "pwsh" || shell === "powershell";
  const own = ownWrites(name, args, shell, powershell);
  if (own !== undefined) {
    return own === null ? null : [...targets, ...own];
  }
  if (FILTERS.has(name)) {
    return targets;
  }
  if (SAFE_PROGRAMS.has(name) && classifyCommand(segment.words.map((word) => word.raw).join(" ")).risk === "safe") {
    return targets;
  }
  return null;
}

/** The targets of a program that writes (`null`: not readable), or `undefined` when it is not a writer. */
function ownWrites(name: string, args: readonly Word[], shell: ShellKind, powershell: boolean): string[] | null | undefined {
  if (powershell) {
    const cmdlet = CMDLET_ALIASES[name] ?? name;
    const spec = CMDLETS[cmdlet];
    return spec === undefined ? undefined : cmdletTargets(spec, args);
  }
  if (shell === "cmd") {
    return ["del", "erase", "copy", "move", "md", "mkdir", "rd", "rmdir", "ren", "rename"].includes(name) ? operands(args, /^\/[A-Za-z]$/, name) : undefined;
  }
  if (name === "tee") {
    return operands(args, /^-./, name);
  }
  if (name === "sed") {
    return sedTargets(args);
  }
  return ["rm", "mv", "cp", "mkdir", "touch", "rmdir"].includes(name) ? operands(args, /^-./, name) : undefined;
}

/** The operands of a unix style command: every word that is not a flag. A target-directory flag (`cp -t`) is not readable here. */
function operands(args: readonly Word[], flag: RegExp, name: string): string[] | null {
  const found: string[] = [];
  let ended = false;
  for (const word of args) {
    if (!ended && !word.quoted && word.text === "--") {
      ended = true;
    } else if (!ended && !word.quoted && flag.test(word.text)) {
      if ((name === "cp" || name === "mv") && /^(?:-[A-Za-z]*t|--target)/.test(word.text)) {
        return null;
      }
    } else {
      found.push(word.text);
    }
  }
  return found.length === 0 ? null : found;
}

/** `sed -i`: the files after the script (or after every `-e`); without `-i` it writes nothing. */
function sedTargets(args: readonly Word[]): string[] | null {
  let inPlace = false;
  let scripted = false;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] as Word;
    const flag = !word.quoted && word.text.startsWith("-") && word.text.length > 1;
    if (!flag) {
      rest.push(word.text);
    } else if (word.text.startsWith("-i") || word.text.startsWith("--in-place")) {
      inPlace = true;
    } else if (word.text === "-e" || word.text === "--expression") {
      scripted = true;
      rest.push(`\0${args[i + 1]?.text ?? ""}`);
      i += 1;
    } else if (!/^-(?:n|s|E|r|u|z|-quiet|-silent|-regexp-extended|-separate)$/.test(word.text)) {
      return null;
    }
  }
  if (!inPlace) {
    return [];
  }
  const scripts = rest.filter((one) => one.startsWith("\0")).map((one) => one.slice(1));
  const files = rest.filter((one) => !one.startsWith("\0"));
  if (!scripted) {
    scripts.push(files.shift() ?? "");
  }
  // a `w` or `e` command or flag writes or runs something the targets do not show
  if (scripts.some((script) => /(?:^|[;\n/])\s*[0-9,$]*[we]\s|\/[0-9gpiI]*[we]\s*$/.test(script))) {
    return null;
  }
  return files.length === 0 ? null : files;
}

/** The path words of a PowerShell cmdlet call (`-Path`, `-LiteralPath`, `-Destination`, positional), or `null` on a parameter it does not know. */
function cmdletTargets(spec: Cmdlet, args: readonly Word[]): string[] | null {
  const found: string[] = [];
  let at = 0;
  const known = [...spec.paths, ...spec.valued, ...spec.switches];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] as Word;
    if (word.quoted || !word.text.startsWith("-") || word.text.length < 2) {
      if (spec.positional[at] !== "other") {
        found.push(...word.text.split(","));
      }
      at += 1;
      continue;
    }
    const colon = word.text.indexOf(":");
    const wanted = word.text.slice(1, colon < 0 ? undefined : colon).toLowerCase();
    const exact = known.filter((one) => one === wanted);
    const matches = exact.length > 0 ? exact : known.filter((one) => one.startsWith(wanted));
    const param = matches[0];
    if (matches.length !== 1 || param === undefined || wanted === "") {
      return null;
    }
    if (spec.switches.includes(param)) {
      continue;
    }
    const value = colon < 0 ? args[i + 1]?.text : word.text.slice(colon + 1);
    if (value === undefined) {
      return null;
    }
    i += colon < 0 ? 1 : 0;
    if (spec.paths.includes(param)) {
      found.push(...value.split(","));
    }
  }
  return found.length === 0 ? null : found;
}

/** Whether the path `word` is, resolved from `base`, inside `rootReal` (not the folder itself), not in a `.git` folder and not a place of secrets. */
function insideRoot(word: string, rootReal: string, base: string): boolean {
  // a glob that can match `..`, and an alternate data stream (`x.txt:stream`)
  if (word === "" || /(?:^|[\\/])\.{1,2}\*$/.test(word) || word.slice(/^[A-Za-z]:/.test(word) ? 2 : 0).includes(":")) {
    return false;
  }
  const target = resolveReal(resolve(base, word));
  if (!isInside(rootReal, target) || target === rootReal) {
    return false;
  }
  const inner = posix(relative(rootReal, target));
  return !holdsSecrets(inner) && !inner.split("/").some((part) => part.toLowerCase() === ".git");
}
