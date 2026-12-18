import { CommandAccess, CommandKind, CommandOrigin, LastGoodPhase, LastGoodSet, Service, definePlugin, watchFiles, PluginCapability } from "@agent-harness/kernel";
import type { Context, ICommandEntry, ISkillEntry } from "@agent-harness/kernel";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { aiSkillInvoke, skillArgumentWords } from "@agent-harness/agent";
import type { SkillShell } from "@agent-harness/agent";
import { AiSkillSchema, aiSkillRender } from "@agent-harness/agent/skills/Skill";
import type { AiSkill } from "@agent-harness/agent/skills/Skill";
import { EXTERNAL_SKILL_ORIGINS, SkillOrigin } from "@agent-harness/core/SkillOrigin";
import type { ExternalSkillOrigin } from "@agent-harness/core/SkillOrigin";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The folders of the person's own skills (what `skills.put` writes and the history keeps), and a way to read them again at once. */
    skillsFiles: SkillsFiles;
  }
  interface Events {
    /** A skill folder was refused after an edit (or the folder could not be listed): the last good set keeps serving. */
    "skills/refused"(refusal: ISkillRefusal): void;
    /** A skill loaded, with something left out or not acted on: a front matter field not supported, a file not attached, a name off the grammar. */
    "skills/warned"(warning: ISkillRefusal): void;
  }
}

/** What `skills/refused` and `skills/warned` carry: the SKILL.md (or file, or folder) and why, named. */
export interface ISkillRefusal {
  readonly path: string;
  readonly message: string;
}

/** What a skill folder may attach: a cap on the count, on one file and on the whole folder, in bytes. Past a cap a file is left out and named in `skills/warned`. */
export const SKILL_FILE_LIMITS = { files: 200, fileBytes: 256 * 1024, totalBytes: 2 * 1024 * 1024 } as const;

/** The name grammar of the Agent Skills standard (and of a `plugin:skill` name later): lowercase words joined by hyphens. */
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Front matter this loader reads. */
const READ_FIELDS = new Set([
  "name", "description", "parameters", "loading", "disable-model-invocation", "license", "allowed-tools",
  "compatibility", "metadata", "user-invocable", "when_to_use", "argument-hint", "context", "agent", "paths", "tools",
]);

/**
 * Fields skills of the Claude Code, Codex, Hermes and OpenClaw ecosystems carry for their own tools or for a catalogue (found by reading 718 skills of the
 * public repositories of those): they say who wrote a skill, where it runs and what it needs. Known, kept out of the way, never a warning.
 */
const ECOSYSTEM_FIELDS = new Set([
  "version", "author", "authors", "maintainer", "platforms", "tags", "category", "repository", "homepage", "title", "display_name", "tier",
  "dependencies", "prerequisites", "environments", "required_environment_variables", "required_commands", "required_credential_files",
]);

/** Claude Code front matter that is known but not acted on yet (a later step of docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md). */
const LATER_FIELDS = new Set(["model", "effort", "hooks", "shell"]);

/** A folder never walked for attached files. */
const SKIPPED_DIRECTORIES = new Set([".git", "node_modules"]);

/** What `external` of the `skills-directory` plugin asks for. */
export interface IExternalSkillRoots {
  readonly home?: string;
  readonly project?: string;
  readonly codexHome?: string;
  readonly nested?: boolean;
  readonly sources?: readonly ExternalSkillOrigin[];
}

/** A skill root and the harness it belongs to. */
export interface ISkillRoot {
  readonly dir: string;
  readonly origin: ExternalSkillOrigin;
}

export interface ISkillsDirectoryOptions {
  /** A folder of skill folders (each with a SKILL.md), or a skill folder itself. */
  readonly directory?: string;
  /** More of the same. */
  readonly directories?: readonly string[];
  /** Prefix for the registry ids (`plugin:` makes the `plugin:skill` names of a bundle). */
  readonly prefix?: string;
  /**
   * Claude Code's skill folders, read after `directory` and `directories`, so they lose to them (off unless given): `<home>/.claude/skills`
   * (a person's), `<project>/.claude/skills` and, with `nested`, every `.claude/skills` up to four folders below the project (a monorepo's).
   * A folder that is not there is skipped.
   */
  readonly claude?: { readonly home?: string; readonly project?: string; readonly nested?: boolean };
  /**
   * The skill folders of other harnesses (off unless given), read after `directory` and `directories` and read-only (`skills.put` never writes there; `skills.list` says
   * the harness as `origin`). Project roots first (`.dsh/skills`, `.agents/skills` and `.agent/skills`, `.claude/skills`, `.codex/skills`, in each folder from `project` up to the
   * repository root, the folder with a `.git`), then the person's (`<home>/.dsh/skills`, `.agents/skills`, `.gemini/config/skills` and `.gemini/antigravity/skills`, `.claude/skills`,
   * `<codexHome>/skills`, default `<home>/.codex/skills`). `home: "~"` is the OS home (a config file cannot know it). `nested` adds the `.claude/skills` below the project; `sources` limits it to some harnesses (default all).
   * A folder that is not there is skipped. `claude` keeps working beside it.
   */
  readonly external?: IExternalSkillRoots;
  /**
   * The folders of this row are the person's own skills (default false): `skills.put` may write them, their edits are recorded in the version history and
   * `skills.list` says `origin: "user"`. Bundles, internal skills and Claude Code's folders are never the person's own.
   */
  readonly user?: boolean;
  /** Lets a skill's `!`command`` run, the commands `allow` names (off unless given: the body then says the command was not run). */
  readonly dynamicContext?: IDynamicContext;
}

/** How far below a project `nested` looks for `.claude/skills`. */
export const NESTED_SKILL_DEPTH = 4;

function nestedClaudeRoots(project: string, depth: number): string[] {
  if (depth > NESTED_SKILL_DEPTH) {
    return [];
  }
  return readdirSync(project, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name) && entry.name !== ".claude")
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const folder = join(project, entry.name);
      const own = join(folder, ".claude", "skills");
      return [...(existsSync(own) && statSync(own).isDirectory() ? [own] : []), ...nestedClaudeRoots(folder, depth + 1)];
    });
}

/** The `.claude/skills` folders `claude` asks for, that exist, in order of precedence, as Claude Code has it: the person's, then the project's, then those below it. */
export function claudeSkillRoots(claude: ISkillsDirectoryOptions["claude"]): string[] {
  if (claude === undefined) {
    return [];
  }
  const roots = [
    ...(claude.home === undefined ? [] : [join(claude.home, ".claude", "skills")]),
    ...(claude.project === undefined ? [] : [join(claude.project, ".claude", "skills")]),
    ...(claude.project !== undefined && claude.nested === true && existsSync(claude.project) ? nestedClaudeRoots(claude.project, 1) : []),
  ];
  return roots.filter((root) => existsSync(root) && statSync(root).isDirectory());
}

/** The folders of `from` up to the repository root (the one holding `.git`), nearest first; only `from` when none holds a `.git`. */
function foldersToRepositoryRoot(from: string): string[] {
  const chain: string[] = [];
  for (let folder = resolve(from); ; folder = dirname(folder)) {
    chain.push(folder);
    if (existsSync(join(folder, ".git"))) {
      return chain;
    }
    if (dirname(folder) === folder) {
      return [chain[0] as string];
    }
  }
}

/** Per source, the folder under a base that holds its skills. Order is the order of precedence. */
const EXTERNAL_SUBFOLDERS: readonly { readonly origin: ExternalSkillOrigin; readonly project: readonly string[]; readonly person: readonly string[] }[] = [
  { origin: SkillOrigin.Dsh, project: [".dsh/skills"], person: [".dsh/skills"] },
  { origin: SkillOrigin.Agents, project: [".agents/skills"], person: [".agents/skills"] },
  { origin: SkillOrigin.Antigravity, project: [".agent/skills"], person: [".gemini/config/skills", ".gemini/antigravity/skills"] },
  { origin: SkillOrigin.Claude, project: [".claude/skills"], person: [".claude/skills"] },
  { origin: SkillOrigin.Codex, project: [".codex/skills"], person: [] },
];

const isFolder = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

/**
 * The skill folders `external` asks for, that exist, in order of precedence (first wins): the project's, from the project up to the repository root, then the person's;
 * in each, `.dsh`, `.agents`, `.agent`, `.claude`, `.codex`. A root named twice is kept once.
 */
export function externalSkillRoots(external: IExternalSkillRoots | undefined): ISkillRoot[] {
  if (external === undefined) {
    return [];
  }
  const sources = new Set<ExternalSkillOrigin>(external.sources ?? EXTERNAL_SKILL_ORIGINS);
  const wanted = EXTERNAL_SUBFOLDERS.filter((row) => sources.has(row.origin));
  const roots: ISkillRoot[] = [];
  if (external.project !== undefined && existsSync(external.project)) {
    const folders = foldersToRepositoryRoot(external.project);
    for (const row of wanted) {
      for (const folder of folders) {
        roots.push(...row.project.map((sub) => ({ dir: join(folder, sub), origin: row.origin })));
      }
    }
    if (external.nested === true && sources.has(SkillOrigin.Claude)) {
      roots.push(...nestedClaudeRoots(external.project, 1).map((dir) => ({ dir, origin: SkillOrigin.Claude })));
    }
  }
  if (external.home !== undefined) {
    const home = external.home;
    for (const row of wanted) {
      const subs = row.origin === SkillOrigin.Codex ? [join(external.codexHome ?? join(home, ".codex"), "skills")] : row.person.map((sub) => join(home, sub));
      roots.push(...subs.map((dir) => ({ dir, origin: row.origin })));
    }
  }
  const seen = new Set<string>();
  return roots.filter((root) => {
    const key = resolve(root.dir);
    if (seen.has(key) || !isFolder(root.dir)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** In a config file the home folder is not known: `home: "~"` means the OS home, and then `$CODEX_HOME` (when set) is the Codex folder. */
function withOsHome(external: IExternalSkillRoots | undefined): IExternalSkillRoots | undefined {
  if (external?.home !== "~") {
    return external;
  }
  const codexHome = external.codexHome ?? process.env["CODEX_HOME"];
  return { ...external, home: homedir(), ...(codexHome === undefined || codexHome === "" ? {} : { codexHome }) };
}

/** A skill read from a folder, in the order its root was given. */
export interface INamedSkillRead extends ISkillRead {
  readonly folder: string;
}

/**
 * One skill per name: the first read wins (the roots are in order of precedence), a later one of the same name is left out and named in
 * `shadowed`, with the folder that beat it.
 */
export function shadowSkills(reads: readonly INamedSkillRead[]): { readonly kept: readonly INamedSkillRead[]; readonly shadowed: readonly ISkillRefusal[] } {
  const winners = new Map<string, INamedSkillRead>();
  const shadowed: ISkillRefusal[] = [];
  for (const read of reads) {
    const winner = winners.get(read.skill.name);
    if (winner === undefined) {
      winners.set(read.skill.name, read);
    } else {
      const path = join(read.folder, "SKILL.md");
      shadowed.push({ path, message: `${path}: skill "${read.skill.name}" is shadowed by ${join(winner.folder, "SKILL.md")}, which comes first` });
    }
  }
  return { kept: [...winners.values()], shadowed };
}

/** A short hash of what a skill says and ships: the `version` the provenance of a call records, so a trace names the exact text that was used. */
export function skillHash(skill: AiSkill): string {
  return createHash("sha256").update(JSON.stringify(skill)).digest("hex").slice(0, 12);
}

/** A loaded skill: the registry entry, plus the `AiSkill` the loop renders and where it came from. */
export interface ISkillFolderEntry extends ISkillEntry {
  readonly skill: AiSkill;
  readonly directory: string;
  /** The other harness whose folder it was read from (read-only): unset for the plugin's own folders. */
  readonly origin?: ExternalSkillOrigin;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/** A SKILL.md that cannot be read as a skill (front matter that is not YAML, or fields the skill refuses): names the file. */
export class SkillRefused extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "SkillRefused";
  }
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Split a SKILL.md into its YAML front matter and its body. `path` is the file, named by a `SkillRefused`. */
export function parseSkillMarkdown(text: string, path = "SKILL.md"): { data: Record<string, unknown>; body: string } {
  const found = FRONTMATTER.exec(text);
  if (found === null) {
    return { data: {}, body: text };
  }
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(found[1] ?? "");
  } catch (error) {
    throw new SkillRefused(path, `the front matter is not valid YAML: ${reason(error)}`);
  }
  const data = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  return { data, body: found[2] ?? "" };
}

export function skillFolders(directory: string): string[] {
  const root = resolve(directory);
  if (existsSync(join(root, "SKILL.md"))) {
    return [root];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "SKILL.md")))
    .map((entry) => join(root, entry.name))
    .sort();
}

function nestedFolders(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name))
    .flatMap((entry) => [join(folder, entry.name), ...nestedFolders(join(folder, entry.name))]);
}

/** `allowed-tools` as the standard writes it (a space or comma separated string) or as a YAML list; anything else is refused, not dropped. */
function allowedToolsOf(value: unknown, path: string): string[] {
  if (typeof value === "string") {
    return value.split(/[\s,]+/).filter((name) => name !== "");
  }
  if (Array.isArray(value) && value.every((name) => typeof name === "string")) {
    return value as string[];
  }
  throw new SkillRefused(path, "allowed-tools is a string of tool names or a list of them");
}

/** `paths` as Claude Code writes it: a comma separated string or a list of globs. */
function pathsOf(value: unknown, path: string): string[] {
  if (typeof value === "string") {
    return value.split(",").map((glob) => glob.trim()).filter((glob) => glob !== "");
  }
  if (Array.isArray(value) && value.every((glob) => typeof glob === "string")) {
    return value as string[];
  }
  throw new SkillRefused(path, "paths is a string of globs or a list of them");
}

/** A front matter value that must be a mapping of JSON values (`metadata`, and `compatibility` when it is not text); anything else is refused. */
function mappingOf(value: unknown, key: string, path: string): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new SkillRefused(path, `${key} is a mapping`);
}

/**
 * The files a skill folder attaches (its scripts, references and templates), path to text, with `/` in the paths and the `SKILL.md` left out.
 * A symbolic link, a file that is not UTF-8 text and a file past `SKILL_FILE_LIMITS` is left out, each named in `skipped`.
 */
export function readSkillFiles(folder: string): { files: Record<string, string>; skipped: ISkillRefusal[] } {
  const files: Record<string, string> = {};
  const skipped: ISkillRefusal[] = [];
  let total = 0;
  const skip = (path: string, why: string): void => {
    skipped.push({ path, message: `${path}: not attached, ${why}` });
  };
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      const name = relative(folder, path).split(sep).join("/");
      if (entry.isSymbolicLink() || lstatSync(path).isSymbolicLink()) {
        skip(path, "a symbolic link");
      } else if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) {
          walk(path);
        }
      } else if (entry.isFile() && name !== "SKILL.md") {
        const size = statSync(path).size;
        if (Object.keys(files).length >= SKILL_FILE_LIMITS.files) {
          skip(path, `the folder has more than ${SKILL_FILE_LIMITS.files} files`);
        } else if (size > SKILL_FILE_LIMITS.fileBytes) {
          skip(path, `${size} bytes is over ${SKILL_FILE_LIMITS.fileBytes}`);
        } else if (total + size > SKILL_FILE_LIMITS.totalBytes) {
          skip(path, `the folder's files are over ${SKILL_FILE_LIMITS.totalBytes} bytes`);
        } else {
          const bytes = readFileSync(path);
          try {
            files[name] = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            total += size;
          } catch {
            skip(path, "not UTF-8 text");
          }
        }
      }
    }
  };
  walk(folder);
  return { files, skipped };
}

/** A skill folder read: the skill, and what was left out or not acted on. */
export interface ISkillRead {
  readonly skill: AiSkill;
  readonly warnings: readonly ISkillRefusal[];
}

/**
 * Read one skill folder into an `AiSkill`, with warnings. The name is the front matter's `name`, else the folder's.
 * The body is literal text (a `$HOME` or a `$1` in it is the text's own) unless the front matter declares `parameters`:
 * then it is a template, `$name` placeholders and `$$` for a dollar, as before.
 */
export function readSkillFolder(folder: string): ISkillRead {
  const path = join(folder, "SKILL.md");
  const attached = readSkillFiles(folder);
  const read = readSkillText(readFileSync(path, "utf8"), path, folder, attached.files);
  return { skill: read.skill, warnings: [...read.warnings, ...attached.skipped] };
}

/**
 * A SKILL.md read from its text, as `readSkillFolder` does from a folder: `path` names the file in a message, `folder` is the skill's directory (its last
 * part is the name the front matter's `name` must be) and `files` what it attaches. A skill embedded in a program has no folder on disk: `folder` is then
 * the name it would have had.
 */
export function readSkillText(markdown: string, path: string, folder: string, files: Readonly<Record<string, string>> = {}): ISkillRead {
  const { data, body } = parseSkillMarkdown(markdown, path);
  const warnings: ISkillRefusal[] = [];
  const warn = (message: string): void => {
    warnings.push({ path, message: `${path}: ${message}` });
  };
  const text = (key: string): string | undefined => (typeof data[key] === "string" ? (data[key] as string) : undefined);
  const flag = (key: string): boolean | undefined => (typeof data[key] === "boolean" ? (data[key] as boolean) : undefined);
  for (const key of Object.keys(data)) {
    if (LATER_FIELDS.has(key)) {
      warn(`front matter "${key}" is not supported yet and is ignored`);
    }
  }
  // one line for all the fields nothing here reads, not one each
  const unknown = Object.keys(data).filter((key) => !READ_FIELDS.has(key) && !LATER_FIELDS.has(key) && !ECOSYSTEM_FIELDS.has(key));
  if (unknown.length > 0) {
    warn(`front matter ${unknown.map((key) => `"${key}"`).join(", ")} ${unknown.length === 1 ? "is not a skill field and is" : "are not skill fields and are"} ignored`);
  }
  if (data["tools"] !== undefined && (!Array.isArray(data["tools"]) || data["tools"].some((tool) => typeof tool !== "string" || !SKILL_NAME.test(tool)))) {
    warn(`front matter "tools" is not a list of tool names and is ignored`);
  }
  const name = text("name") ?? basename(folder);
  if (!SKILL_NAME.test(name) || name !== basename(folder)) {
    warn(`the name "${name}" is not the folder's name in lowercase words joined by hyphens`);
  }
  if (data["context"] !== undefined && data["context"] !== "fork") {
    warn(`front matter "context" is "${String(data["context"])}": only "fork" is supported, the skill runs in place`);
  }
  const declared = Array.isArray(data["parameters"]) && data["parameters"].length > 0;
  const made = AiSkillSchema.safeParse({
    name,
    description: text("description") ?? "",
    template: declared ? body.trim() : body.trim().replaceAll("$", "$$$$"),
    directory: folder,
    files: { ...files },
    ...(Array.isArray(data["parameters"]) ? { parameters: data["parameters"] } : {}),
    ...(data["loading"] === "inline" || data["loading"] === "on_demand" ? { loading: data["loading"] } : {}),
    ...(flag("disable-model-invocation") === true ? { disableModelInvocation: true } : {}),
    ...(flag("user-invocable") === false ? { userInvocable: false } : {}),
    ...(data["context"] === "fork" ? { forked: true } : {}),
    ...(text("agent") === undefined ? {} : { agent: text("agent") }),
    ...(data["paths"] === undefined ? {} : { paths: pathsOf(data["paths"], path) }),
    ...(text("license") === undefined ? {} : { license: text("license") }),
    ...(text("when_to_use") === undefined ? {} : { whenToUse: text("when_to_use") }),
    ...(text("argument-hint") === undefined ? {} : { argumentHint: text("argument-hint") }),
    ...(data["allowed-tools"] === undefined ? {} : { allowedTools: allowedToolsOf(data["allowed-tools"], path) }),
    ...(data["compatibility"] === undefined ? {} : { compatibility: typeof data["compatibility"] === "string" ? data["compatibility"] : mappingOf(data["compatibility"], "compatibility", path) }),
    ...(data["metadata"] === undefined ? {} : { metadata: mappingOf(data["metadata"], "metadata", path) }),
  });
  if (!made.success) {
    throw new SkillRefused(path, `the front matter is not a skill: ${reason(made.error)}`);
  }
  return { skill: made.data, warnings };
}

/** The script tools a skill lists in its front matter (`tools:`, names in the skill-name grammar); anything that is not such a list is empty. */
export function skillToolsOf(markdown: string): string[] {
  const tools = parseSkillMarkdown(markdown).data["tools"];
  return Array.isArray(tools) ? tools.filter((tool): tool is string => typeof tool === "string" && SKILL_NAME.test(tool)) : [];
}

/** Read one skill folder into an `AiSkill` (`readSkillFolder` without the warnings). */
export function loadSkillFolder(folder: string): AiSkill {
  return readSkillFolder(folder).skill;
}

/**
 * What a deployment lets a skill's dynamic commands (`!`cmd``) do. Off unless given. A command runs only when it matches one of `allow` (`*` is any run
 * of characters, over the whole command as written), is split into words and started directly, with no shell (so no pipe, no `&&`, no redirect, no
 * expansion), in the skill's folder, with a time limit and a cap on its output.
 */
export interface IDynamicContext {
  readonly allow: readonly string[];
  readonly timeoutMs?: number;
  readonly maxChars?: number;
}

export const DYNAMIC_COMMAND_LIMITS = { timeoutMs: 10_000, maxChars: 20_000 } as const;

const escapedPattern = (pattern: string): string => pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");

/** The runner of dynamic commands for `dynamic`: it throws, with the reason, for a command it refuses or that fails. */
export function skillShell(dynamic: IDynamicContext): SkillShell {
  const limits = { ...DYNAMIC_COMMAND_LIMITS, ...(dynamic.timeoutMs === undefined ? {} : { timeoutMs: dynamic.timeoutMs }), ...(dynamic.maxChars === undefined ? {} : { maxChars: dynamic.maxChars }) };
  return (command, cwd) => {
    if (!dynamic.allow.some((pattern) => new RegExp(`^${escapedPattern(pattern)}$`).test(command))) {
      throw new Error(`"${command}" is not one of the dynamic commands this deployment allows`);
    }
    const words = skillArgumentWords(command);
    if (words.length === 0) {
      throw new Error("the command is empty");
    }
    // sync because `SkillShell` is a sync seam (the skill body is built in one pass); the 10 s limit bounds the block
    const done = Bun.spawnSync(words, { cwd, stdout: "pipe", stderr: "pipe", timeout: limits.timeoutMs, windowsHide: true });
    if (done.exitCode !== 0) {
      const why = done.exitCode === null ? `it did not end in ${limits.timeoutMs} ms` : `it exited with ${done.exitCode}: ${done.stderr.toString().trim().slice(0, 200)}`;
      throw new Error(`"${command}": ${why}`);
    }
    const out = done.stdout.toString();
    return out.length <= limits.maxChars ? out : `${out.slice(0, limits.maxChars)}\n[... output cut at ${limits.maxChars} characters]`;
  };
}

function entryOf(skill: AiSkill, shell?: SkillShell, origin?: ExternalSkillOrigin): ISkillFolderEntry {
  const inputs = Object.fromEntries(skill.parameters.map((parameter) => [parameter.name, parameter.description]));
  return {
    description: skill.description,
    inputs,
    skill,
    directory: skill.directory,
    ...(origin === undefined ? {} : { origin }),
    render: (given) => aiSkillRender(skill, given ?? {}),
    invoke: (invocation) => aiSkillInvoke(skill, { ...invocation, ...(shell === undefined ? {} : { shell }) }),
    userInvocable: skill.userInvocable,
    version: skillHash(skill),
    ...(skill.allowedTools === null ? {} : { allowedTools: skill.allowedTools }),
  };
}

/** The `/name` of a skill a person may call: a prompt command whose text is the skill's body with the arguments substituted, never offered to the model (which has the `skills` tool). */
function commandOf(skill: AiSkill, shell?: SkillShell): ICommandEntry {
  return {
    kind: CommandKind.Prompt,
    description: skill.description,
    access: CommandAccess.Read,
    origin: CommandOrigin.Plugin,
    modelInvocable: false,
    version: skillHash(skill),
    template: skill.template,
    expand: ({ raw, sessionId }) => aiSkillInvoke(skill, { arguments: raw, appendArguments: true, ...(sessionId === undefined ? {} : { sessionId }), ...(shell === undefined ? {} : { shell }) }),
    ...(skill.argumentHint === null ? {} : { argumentHint: skill.argumentHint }),
    ...(skill.allowedTools === null ? {} : { allowedTools: skill.allowedTools }),
  };
}

/**
 * Register one skill as `id`: in `skills`, and, when a person may call it, as the command `/id` (the plugin that is `ctx` removes both when it goes).
 * Returns a function that removes both again (to register an edited skill in its place).
 */
export function registerSkill(ctx: Context, skill: AiSkill, id: string, shell?: SkillShell, origin?: ExternalSkillOrigin): () => void {
  const removes = [ctx.skills.register(id, entryOf(skill, shell, origin), ctx)];
  if (skill.userInvocable) {
    removes.push(ctx.commands.register(id, { ...commandOf(skill, shell), name: id }, ctx));
  }
  return () => {
    for (const remove of removes.splice(0)) {
      remove();
    }
  };
}

/**
 * The person's own skill folders, and a re-read that makes a write show in the `skills` registry at once. Several rows may add folders (`skills-authored`
 * always, `skills-directory` with `user: true`); the service exists only when one does, so a host with none refuses `skills.put`.
 */
export class SkillsFiles extends Service {
  private readonly folders = new Set<string>();
  private readonly rereads = new Set<() => void>();

  constructor(ctx: Context) {
    super(ctx, "skillsFiles");
  }

  /** The first folder of the person's own skills: where a new skill is written. */
  get directory(): string | null {
    return [...this.folders][0] ?? null;
  }

  /** Add user-owned roots and the re-read of their row; the returned function removes both. */
  join(roots: readonly string[], reread: () => void): () => void {
    const resolved = roots.map((root) => resolve(root));
    for (const root of resolved) {
      this.folders.add(root);
    }
    this.rereads.add(reread);
    return () => {
      for (const root of resolved) {
        this.folders.delete(root);
      }
      this.rereads.delete(reread);
    };
  }

  /** Whether `directory` (a skill folder) is inside one of the user-owned roots. */
  owns(directory: string): boolean {
    return underAny(directory, this.folders);
  }

  /** Read the folders again now. */
  refresh(): void {
    for (const reread of this.rereads) {
      reread();
    }
  }
}

function underAny(directory: string, roots: Iterable<string>): boolean {
  const target = resolve(directory);
  return [...roots].some((root) => {
    const inside = relative(resolve(root), target);
    return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
  });
}

/** Make `roots` user-owned skill roots of this row (created with the first one): `reread` is what `skills.put` and a restore call to show a write. Removed with the plugin. */
export function joinUserSkills(ctx: Context, roots: readonly string[], reread: () => void): void {
  const service = ctx.get("skillsFiles") ?? new SkillsFiles(ctx);
  ctx.effect(() => service.join(roots, reread));
}

// ── the history of the person's own skills ──────────────────────────────────────────────────────────────────────────

/** What the history keeps of a skill folder: the exact SKILL.md, the text files beside it, and the hash of what it loads to (the `version` a trace names). */
export function skillSnapshot(name: string, skillMd: string, files: Readonly<Record<string, string>>, legacyHash: string): Record<string, unknown> {
  return { name, skillMd, files: { ...files }, legacyHash };
}

/** The snapshot of a skill folder as it is on disk now. */
export function skillFolderSnapshot(folder: string, skill: AiSkill): Record<string, unknown> {
  return skillSnapshot(skill.name, readFileSync(join(folder, "SKILL.md"), "utf8"), readSkillFiles(folder).files, skillHash(skill));
}

// What this process wrote through `writeSkillFolder` lately, by SKILL.md path: the host and the tool record those themselves (with their caller), so a folder reload must not record them again as a hand edit.
// Held on `globalThis`: the kernel may load a plugin as another instance of this module than the host's.
const OWN_WRITES_KEY = Symbol.for("agent-harness.plugin-skills.own-writes");
const OWN_WRITES: Map<string, { readonly text: string; readonly at: number }> = ((globalThis as Record<symbol, unknown>)[OWN_WRITES_KEY] ??= new Map()) as Map<string, { readonly text: string; readonly at: number }>;
const HANDED_KEY = Symbol.for("agent-harness.plugin-skills.handed");
const HANDED: Map<string, string> = ((globalThis as Record<symbol, unknown>)[HANDED_KEY] ??= new Map()) as Map<string, string>;
const OWN_WRITE_MS = 10_000;

/** Note that this process wrote `text` as the SKILL.md at `path`. */
export function noteOwnSkillWrite(path: string, text: string): void {
  OWN_WRITES.set(resolve(path), { text, at: Date.now() });
}

/** Whether `text` is what `writeSkillFolder` wrote to `path` in the last few seconds (not a hand edit); a match is used up. */
export function takeOwnSkillWrite(path: string, text: string, now: number = Date.now()): boolean {
  const key = resolve(path);
  const own = OWN_WRITES.get(key);
  if (own === undefined || own.text !== text || now - own.at >= OWN_WRITE_MS) {
    return false;
  }
  OWN_WRITES.delete(key);
  return true;
}

/**
 * The history hook of the person's own skill folders: a skill that loaded in this pass (never a refused one) and whose snapshot differs from what this process
 * last handed is given to the `versions` seam as source `file`, author null; the seam writes nothing when the content equals the latest version. What the host
 * or the tool wrote itself is recorded by them with their caller, so it is skipped here. Best effort: a store that fails is a warning.
 */
export function recordSkillReloads(ctx: Context, loaded: readonly { readonly folder: string; readonly skill: AiSkill }[]): void {
  const versions = ctx.get("versions");
  if (versions === undefined) {
    return;
  }
  for (const { folder, skill } of loaded) {
    let snapshot: Record<string, unknown>;
    try {
      snapshot = skillFolderSnapshot(folder, skill);
    } catch (error) {
      console.warn(`skill history could not read ${folder}: ${reason(error)}`);
      continue;
    }
    const stamp = JSON.stringify(snapshot);
    const own = takeOwnSkillWrite(join(folder, "SKILL.md"), String(snapshot["skillMd"]));
    if (HANDED.get(resolve(folder)) === stamp) {
      continue;
    }
    HANDED.set(resolve(folder), stamp);
    if (own) {
      continue;
    }
    versions.record("skill", skill.name, snapshot, { author: null, source: "file" }).catch((error: unknown) => console.warn(`skill history could not record ${skill.name}: ${reason(error)}`));
  }
}

/**
 * Plugin `skills-directory`: reads the skill folders under its directories when mounted and registers each in `skills`.
 * Mount it again under another row id for another directory. It reads at mount time; while the kernel watches
 * (`kernel.watch()`) an edit, addition or removal of a skill re-applies the plugin (a skill folder that no longer loads is refused: named in `skills/refused`, and
 * the last good set keeps serving). Otherwise `kernel.replace(id)` remounts it. Unmounting removes its skills.
 */
export default definePlugin<ISkillsDirectoryOptions>({
  name: "skills-directory",
  inject: ["skills", "commands"],
  capabilities: [PluginCapability.ContributeSkills, PluginCapability.ContributeCommands],
  apply(ctx, options) {
    const shell = options.dynamicContext === undefined ? undefined : skillShell(options.dynamicContext);
    const configured = [...(options.directory === undefined ? [] : [options.directory]), ...(options.directories ?? [])];
    for (const directory of configured) {
      if (!existsSync(directory) || !statSync(directory).isDirectory()) {
        throw new Error(`skills directory "${directory}" does not exist`);
      }
    }
    // the configured folders first: they win over Claude Code's, which are read only when asked for and skipped when absent
    const roots = [...claudeSkillRoots(options.claude).map((dir): ISkillRoot => ({ dir, origin: SkillOrigin.Claude })), ...externalSkillRoots(withOsHome(options.external))];
    const originOfRoot = new Map<string, ExternalSkillOrigin>();
    for (const root of roots) {
      if (!originOfRoot.has(resolve(root.dir))) {
        originOfRoot.set(resolve(root.dir), root.origin);
      }
    }
    const directories = [...configured, ...[...originOfRoot.keys()].filter((dir) => !configured.some((own) => resolve(own) === dir))];
    const originOfFolder = (folder: string): ExternalSkillOrigin | undefined => originOfRoot.get(resolve(dirname(folder))) ?? originOfRoot.get(resolve(folder));
    // the watch is not recursive: a skill's folder and the folders under it (scripts/, references/) are each a target, so an attached file's edit reloads it
    const watched = directories.flatMap((directory) => [directory, ...skillFolders(directory).flatMap((folder) => [folder, ...nestedFolders(folder)])]);
    const files = new LastGoodSet<string, AiSkill, ISkillRefusal>({
      announce: (refusal) => {
        console.warn(`skill refused: ${refusal.message}`);
        ctx.emit("skills/refused", refusal);
      },
    });
    // one pass over every folder: the skills that load, and the folders refused (named)
    const readAll = (): { good: Map<string, AiSkill>; refused: Map<string, ISkillRefusal> } => {
      const good = new Map<string, AiSkill>();
      const refused = new Map<string, ISkillRefusal>();
      for (const directory of directories) {
        let folders: string[];
        try {
          folders = skillFolders(directory);
        } catch (error) {
          refused.set(directory, { path: directory, message: `${directory}: ${reason(error)}` });
          continue;
        }
        for (const folder of folders) {
          try {
            good.set(folder, loadSkillFolder(folder));
          } catch (error) {
            const path = error instanceof SkillRefused ? error.path : join(folder, "SKILL.md");
            refused.set(folder, { path, message: error instanceof SkillRefused ? error.message : `${path}: ${reason(error)}` });
          }
        }
      }
      return { good, refused };
    };
    watchFiles(ctx, watched, () => {
      // a bad edit is announced and the registered set stays; a good one re-applies the plugin, which reads it all again
      if (files.read(readAll()).phase !== LastGoodPhase.Refusing) {
        void ctx.fiber.restart();
      }
    });
    const all = directories.flatMap((directory) => skillFolders(directory).map((folder): INamedSkillRead => ({ ...readSkillFolder(folder), folder })));
    const { kept: reads, shadowed } = shadowSkills(all);
    const loaded = reads.map((read) => read.skill);
    files.apply(new Map(loaded.map((skill) => [skill.directory, skill] as const)));
    for (const warning of [...shadowed, ...reads.flatMap((read) => read.warnings)]) {
      console.warn(`skill warning: ${warning.message}`);
      ctx.emit("skills/warned", warning);
    }
    for (const skill of loaded) {
      registerSkill(ctx, skill, `${options.prefix ?? ""}${skill.name}`, shell, originOfFolder(skill.directory));
    }
    if (options.user === true && configured.length > 0) {
      // `skills.put` and a restore write into the first folder and ask for a re-read: the plugin applies again (reads and registers it all)
      joinUserSkills(ctx, configured, () => void ctx.fiber.restart());
      recordSkillReloads(ctx, reads.filter((read) => underAny(read.folder, configured)).map((read) => ({ folder: read.folder, skill: read.skill })));
    }
  },
});
