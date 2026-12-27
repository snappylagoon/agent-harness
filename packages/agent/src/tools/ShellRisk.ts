import { holdsSecrets, posix } from "./FilePaths";
import { shlexSplit, simpleCommands } from "./Commands";
import type { ShellKind } from "./Shell";
import {
  DISCARD_TARGETS,
  FIND_RISKY_FLAGS,
  GIT_BRANCH_CHANGES,
  GIT_FLAG_ONLY,
  GIT_READ_SUBCOMMANDS,
  GIT_RISKY_ARGS,
  GIT_RISKY_SUBCOMMANDS,
  PACKAGE_MANAGERS,
  PACKAGE_RISKY_VERBS,
  PIPE_SINKS,
  RISKY_PROGRAMS,
  SAFE_PROGRAMS,
  SCRIPT_BLOCK_PROGRAMS,
  SCRIPT_DANGER,
  SHELL_PROGRAMS,
  UNSAFE_ARGS,
  VERSION_FLAGS,
  VERSION_PROGRAMS,
} from "./ShellRules";

export type ShellRisk = "safe" | "risky" | "unsure";
export type ShellVerdict = { readonly risk: ShellRisk; readonly reason: string };

const verdict = (risk: ShellRisk, reason: string): ShellVerdict => ({ risk, reason });

const REDIRECT = /(?:&>>?|\d*>>?\|?)(?!&)\s*([^\s;&|)]*)/g;

function masked(command: string): { readonly text: string; readonly substitution: boolean } {
  let text = "";
  let substitution = false;
  let quote: string | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const char = command.charAt(i);
    const next = command.charAt(i + 1);
    if (quote === "'") {
      if (char === "'") {
        quote = null;
        text += "_";
      }
    } else if (quote === '"') {
      if (char === "\\") {
        i += 1;
      } else if (char === '"') {
        quote = null;
        text += "_";
      } else if (char === "`" || (char === "$" && next === "(")) {
        substitution = true;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "`" || (char === "$" && next === "(") || ((char === "<" || char === ">") && next === "(")) {
      substitution = true;
    } else if (char === "\\") {
      i += 1;
      text += "_";
    } else {
      text += char;
    }
  }
  return { text, substitution };
}

function program(word: string): string {
  const name = word.replaceAll("\\", "/").split("/").pop() ?? word;
  return name.toLowerCase().replace(/\.exe$/, "");
}

const FIND_PATTERN_TESTS: ReadonlySet<string> = new Set([
  "-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename",
  "-regex", "-iregex", "-lname", "-ilname",
]);

function pathArguments(name: string, args: readonly string[]): readonly string[] {
  if (name === "echo" || name === "write-output" || name === "printf") {
    return args.filter((arg, index) => /[<>]/.test(arg) || /[<>]$/.test(args[index - 1] ?? ""));
  }
  if (name === "find") {
    const paths: string[] = [];
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!;
      // Action arguments belong to the invoked program, even when they resemble predicates.
      if (FIND_RISKY_FLAGS.has(arg)) return paths.concat(args.slice(i));
      paths.push(arg);
      if (FIND_PATTERN_TESTS.has(arg) && i + 1 < args.length && !/[<>]/.test(args[i + 1]!)) {
        i += 1;
      }
    }
    return paths;
  }
  if (name !== "grep" && name !== "egrep" && name !== "fgrep") {
    return args;
  }
  const paths: string[] = [];
  let patternSeen = false;
  let endOptions = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!endOptions && (arg === "--exclude-from" || arg.startsWith("--exclude-from="))) {
      const file = arg === "--exclude-from" ? args[++i] : arg.slice("--exclude-from=".length);
      if (file !== undefined) paths.push(file);
      continue;
    }
    if (!endOptions && arg === "--") {
      endOptions = true;
      continue;
    }
    if (!endOptions && (arg === "-e" || arg === "--regexp")) {
      i += 1;
      patternSeen = true;
      continue;
    }
    if (!endOptions && (arg === "-f" || arg === "--file")) {
      const file = args[i + 1];
      if (file !== undefined) paths.push(file);
      i += 1;
      patternSeen = true;
      continue;
    }
    if (!endOptions && arg.startsWith("--file=")) {
      paths.push(arg.slice("--file=".length));
      patternSeen = true;
      continue;
    }
    if (!endOptions && arg.startsWith("-") && !arg.startsWith("--") && arg.slice(1).includes("f")) {
      const flags = arg.slice(1);
      const fileAt = flags.indexOf("f");
      const file = flags.slice(fileAt + 1) || args[i + 1];
      if (file !== undefined) paths.push(file);
      if (flags.slice(fileAt + 1) === "") i += 1;
      patternSeen = true;
      continue;
    }
    if (!endOptions && (arg.startsWith("--regexp=") || (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 2 && arg.slice(1).includes("e")))) {
      patternSeen = true;
      continue;
    }
    if (!endOptions && arg.startsWith("--")) {
      if (["--include", "--exclude", "--exclude-dir", "--label", "--binary-files", "--directories", "--devices", "--max-count", "--after-context", "--before-context", "--context"].includes(arg)) {
        i += 1;
      }
      continue;
    }
    if (!endOptions && arg.startsWith("-") && arg !== "-") {
      continue;
    }
    if (!patternSeen) {
      patternSeen = true;
      continue;
    }
    paths.push(arg);
  }
  return paths;
}

function touchesSecrets(args: readonly string[], name?: string): string | null {
  const names = (arg: string): boolean => holdsSecrets(posix(arg.replaceAll("\\", "/"))) || (arg.includes(":") && holdsSecrets(posix(arg.slice(arg.lastIndexOf(":") + 1).replaceAll("\\", "/"))));
  return pathArguments(name ?? "", args).find((arg) => !arg.startsWith("-") && !arg.startsWith("!") && names(arg)) ?? null;
}

const secretVerdict = (what: string, secret: string): ShellVerdict => verdict("unsure", `${what} names ${secret}, a place of keys or credentials`);

const GIT_MARKER_METADATA = /^\s*Get-Item[ \t]+(?:-LiteralPath[ \t]+)?(?:"([a-z0-9._ /\\:-]+)"|'([a-z0-9._ /\\:-]+)'|([a-z0-9._/\\:-]+))[ \t]*\|[ \t]*Select-Object[ \t]+(?:-Property[ \t]+)?([a-z]+(?:[ \t]*,[ \t]*[a-z]+)*)[ \t]*(?:;|\r?\n|$)/i;
const GIT_MARKER_PROPERTIES: ReadonlySet<string> = new Set(["fullname", "mode", "length", "attributes"]);

function afterGitMarkerMetadata(command: string): string {
  const match = GIT_MARKER_METADATA.exec(command);
  if (match === null) return command;
  const path = (match[1] ?? match[2] ?? match[3] ?? "").replaceAll("\\", "/").toLowerCase();
  const segments = path.replace(/^[a-z]:\//, "").split("/");
  if (path.startsWith("//") || segments.some(part => part === ".." || part.includes(":")) || segments.pop() !== ".git" || holdsSecrets(segments.join("/"))) {
    return command;
  }
  const properties = (match[4] ?? "").toLowerCase().split(",").map(property => property.trim());
  return properties.every(property => GIT_MARKER_PROPERTIES.has(property)) ? command.slice(match[0].length) : command;
}

export function namesSecretPath(command: string, shell?: ShellKind): boolean {
  const remaining = shell === "powershell" || shell === "pwsh" ? afterGitMarkerMetadata(command) : command;
  // A backslash is a path separator in PowerShell and cmd and an escape in Git Bash: an unquoted `C:\Users\x\.ssh\id_rsa`
  // is read both ways, so the dialects ask for the same commands.
  const spellings = remaining.includes("\\") ? [remaining, remaining.replaceAll("\\", "/")] : [remaining];
  return spellings.some((text) =>
    simpleCommands(text).some((stage) => {
      try {
        const words = shlexSplit(stage);
        return touchesSecrets(words.slice(1), program(words[0] ?? "")) !== null;
      } catch {
        return false;
      }
    }),
  );
}

function gitLeadingOptions(args: readonly string[]): { readonly rest: readonly string[]; readonly folders: readonly string[] } {
  const folders: string[] = [];
  let at = 0;
  for (;;) {
    const arg = args[at];
    if (arg === "-C" && args[at + 1] !== undefined) {
      folders.push(args[at + 1] as string);
      at += 2;
    } else if (arg === "--no-pager" || arg === "-P" || arg === "--no-optional-locks") {
      at += 1;
    } else {
      return { rest: args.slice(at), folders };
    }
  }
}

function gitVerdict(allArgs: readonly string[]): ShellVerdict {
  const { rest: args, folders } = gitLeadingOptions(allArgs);
  const place = touchesSecrets(folders);
  if (place !== null) {
    return secretVerdict("git -C", place);
  }
  const [sub = "", ...rest] = args;
  if (VERSION_FLAGS.has(sub) && rest.length === 0) {
    return verdict("safe", "git version");
  }
  if (sub.startsWith("-")) {
    return verdict("unsure", "git with an option before its subcommand");
  }
  if (GIT_RISKY_SUBCOMMANDS.has(sub)) {
    return verdict("risky", `git ${sub} changes the repository or reaches a remote`);
  }
  if (sub === "checkout" && (rest.includes("--") || rest.includes("-f") || rest.includes("--force") || rest.includes("."))) {
    return verdict("risky", "git checkout discards changes");
  }
  if (sub === "branch" && rest.some((arg) => GIT_BRANCH_CHANGES.test(arg))) {
    return verdict("risky", "git branch deletes, renames or copies a branch");
  }
  const only = GIT_FLAG_ONLY[sub];
  if (only !== undefined) {
    return (rest.length === 0 && sub !== "stash") || (rest.length > 0 && rest.every((arg) => only.has(arg))) ? verdict("safe", `git ${sub}`) : verdict("unsure", `git ${sub} with arguments`);
  }
  if (!GIT_READ_SUBCOMMANDS.has(sub)) {
    return verdict("unsure", `git ${sub} is not on the read-only list`);
  }
  if (rest.some((arg) => GIT_RISKY_ARGS.some((pattern) => pattern.test(arg)))) {
    return verdict("unsure", `git ${sub} with an option that writes or runs code`);
  }
  const secret = touchesSecrets(rest);
  return secret === null ? verdict("safe", `git ${sub}`) : secretVerdict(`git ${sub}`, secret);
}

const GH_READ_COMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: new Set(["view", "diff", "list", "checks", "status"]),
  issue: new Set(["view", "list"]),
  repo: new Set(["view"]),
};

function ghReadVerdict(args: readonly string[]): ShellVerdict | null {
  const [group = "", sub = "", ...rest] = args;
  if (!(GH_READ_COMMANDS[group]?.has(sub) ?? false)) {
    return null;
  }
  const secret = touchesSecrets(rest);
  return secret === null ? verdict("safe", `gh ${group} ${sub} only reads`) : secretVerdict(`gh ${group} ${sub}`, secret);
}

export type ClassifyOptions = { readonly readOnlyGh?: boolean };

function braceText(text: string): string | null {
  const blocks: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charAt(i) === "{") {
      if (depth === 0) {
        from = i + 1;
      }
      depth += 1;
    } else if (text.charAt(i) === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        blocks.push(text.slice(from, i));
      }
    }
  }
  return blocks.length === 0 ? null : blocks.join(" ; ");
}

function runsDangerous(text: string): string | null {
  const word = (text.match(/[A-Za-z%?.][\w.-]*/g) ?? []).find((one) => RISKY_PROGRAMS.has(one.toLowerCase()) || SHELL_PROGRAMS.has(one.toLowerCase()));
  return word ?? (SCRIPT_DANGER.test(text) ? "a call that writes or runs code" : null);
}

function wrappedVerdict(name: string, args: readonly string[], options: ClassifyOptions): ShellVerdict | null {
  const cmd = name === "cmd";
  const run = cmd ? /^\/[ck]$/i : /^-(?:c|command)$/i;
  const quiet = cmd ? /^\/[dsqau]$/i : /^-(?:nologo|noprofile|noninteractive|nol|nop|noni)$/i;
  const at = args.findIndex((arg) => run.test(arg));
  if (at < 0 || !args.slice(0, at).every((arg) => quiet.test(arg))) {
    return null;
  }
  const inner = args.slice(at + 1).join(" ").trim();
  if (inner === "") {
    return null;
  }
  const one = classifyCommand(inner, options);
  return one.risk === "safe" ? verdict("safe", `${name} runs only reading commands`) : one;
}

function stageVerdict(stage: string, options: ClassifyOptions): ShellVerdict {
  let words: string[];
  try {
    words = shlexSplit(stage);
  } catch {
    return verdict("unsure", "a quote is not closed");
  }
  const first = words[0];
  if (first === undefined) {
    return verdict("safe", "nothing to run");
  }
  const name = program(first);
  const args = words.slice(1);
  if (first.includes("=") || first.startsWith("$")) {
    return verdict("unsure", "an assignment or a variable as the program");
  }
  if (name === "cmd" || name === "powershell" || name === "pwsh") {
    const wrapped = wrappedVerdict(name, args, options);
    if (wrapped !== null) {
      return wrapped;
    }
  }
  if (first.startsWith("{")) {
    const danger = runsDangerous(stage);
    return danger === null ? verdict("unsure", "a block of commands") : verdict("risky", `a block that uses ${danger}`);
  }
  if (SCRIPT_BLOCK_PROGRAMS.has(name)) {
    const block = braceText(stage) ?? "";
    const danger = runsDangerous(block);
    return danger === null ? verdict("safe", `${name} only filters`) : verdict("risky", `${name} runs ${danger}`);
  }
  if (SHELL_PROGRAMS.has(name) || RISKY_PROGRAMS.has(name)) {
    return verdict("risky", `${name} ${SHELL_PROGRAMS.has(name) ? "runs other commands" : "removes, moves, reconfigures or reaches the network"}`);
  }
  if (name === "git") {
    return gitVerdict(args);
  }
  if (name === "gh" && options.readOnlyGh === true) {
    const read = ghReadVerdict(args);
    if (read !== null) {
      return read;
    }
  }
  if (name === "sed" && args.some((arg) => /^-[A-Za-z]*i/.test(arg) || arg === "--in-place" || arg.startsWith("--in-place="))) {
    return verdict("risky", "sed -i rewrites files");
  }
  if (name === "find") {
    if (args.some((arg) => FIND_RISKY_FLAGS.has(arg))) {
      return verdict("risky", "find deletes or runs commands");
    }
    const secret = touchesSecrets(args, name);
    return secret === null ? verdict("safe", "find") : secretVerdict("find", secret);
  }
  if (PACKAGE_MANAGERS.has(name)) {
    const verb = args.find((arg) => !arg.startsWith("-"));
    if (verb !== undefined && PACKAGE_RISKY_VERBS.has(verb.toLowerCase())) {
      return verdict("risky", `${name} ${verb} downloads or changes packages`);
    }
  }
  if (VERSION_PROGRAMS.has(name) && args.length === 1 && VERSION_FLAGS.has(args[0] ?? "")) {
    return verdict("safe", `${name} prints its version`);
  }
  if (!SAFE_PROGRAMS.has(name)) {
    return verdict("unsure", `${name} is not on the read-only list`);
  }
  if ((UNSAFE_ARGS[name] ?? []).some((pattern) => args.some((arg) => pattern.test(arg)))) {
    return verdict("unsure", `${name} with an option that writes or runs code`);
  }
  const secret = touchesSecrets(args, name);
  return secret === null ? verdict("safe", `${name} only reads`) : secretVerdict(name, secret);
}

export function classifyCommand(command: string, options: ClassifyOptions = {}): ShellVerdict {
  const text = command.trim();
  if (text === "" || text.length > 4000 || text.includes("\0")) {
    return verdict("unsure", "an empty, very long or unreadable command");
  }
  const { text: bare, substitution } = masked(text);
  if (substitution) {
    return verdict("risky", "a command substitution runs a command inside the command");
  }
  for (const match of bare.matchAll(REDIRECT)) {
    if (!DISCARD_TARGETS.test(match[1] ?? "")) {
      return verdict("risky", "a redirection writes a file");
    }
  }
  if (/<<|<\(/.test(bare)) {
    return verdict("unsure", "a here-document");
  }
  const stages = simpleCommands(text);
  const piped = /(^|[^|])\|(?!\|)/.test(bare);
  if (piped) {
    for (const stage of stages.slice(1)) {
      const name = program(stage.trim().split(/\s+/)[0] ?? "");
      if (PIPE_SINKS.has(name)) {
        return verdict("risky", `a pipe into ${name} runs what it reads`);
      }
    }
  }
  let found: ShellVerdict = verdict("safe", "every command only reads");
  for (const stage of stages) {
    const one = stageVerdict(stage, options);
    if (one.risk === "risky") {
      return one;
    }
    if (one.risk === "unsure" && found.risk === "safe") {
      found = one;
    }
  }
  return found;
}
