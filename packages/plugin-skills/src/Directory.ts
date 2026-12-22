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
    skillsFiles: SkillsFiles;
  }
  interface Events {
    "skills/refused"(refusal: ISkillRefusal): void;
    "skills/warned"(warning: ISkillRefusal): void;
  }
}

export interface ISkillRefusal {
  readonly path: string;
  readonly message: string;
}

export const SKILL_FILE_LIMITS = { files: 200, fileBytes: 256 * 1024, totalBytes: 2 * 1024 * 1024 } as const;

const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const READ_FIELDS = new Set([
  "name", "description", "parameters", "loading", "disable-model-invocation", "license", "allowed-tools",
  "compatibility", "metadata", "user-invocable", "when_to_use", "argument-hint", "context", "agent", "paths", "tools", "hidden_when_tools_loaded",
]);

const ECOSYSTEM_FIELDS = new Set([
  "version", "author", "authors", "maintainer", "platforms", "tags", "category", "repository", "homepage", "title", "display_name", "tier",
  "dependencies", "prerequisites", "environments", "required_environment_variables", "required_commands", "required_credential_files",
]);

const LATER_FIELDS = new Set(["model", "effort", "hooks", "shell"]);

const SKIPPED_DIRECTORIES = new Set([".git", "node_modules"]);

export interface IExternalSkillRoots {
  readonly home?: string;
  readonly project?: string;
  readonly codexHome?: string;
  readonly nested?: boolean;
  readonly sources?: readonly ExternalSkillOrigin[];
}

export interface ISkillRoot {
  readonly dir: string;
  readonly origin: ExternalSkillOrigin;
}

export interface ISkillsDirectoryOptions {
  readonly directory?: string;
  readonly directories?: readonly string[];
  readonly prefix?: string;
  readonly claude?: { readonly home?: string; readonly project?: string; readonly nested?: boolean };
  readonly external?: IExternalSkillRoots;
  readonly user?: boolean;
  readonly dynamicContext?: IDynamicContext;
}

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

const EXTERNAL_SUBFOLDERS: readonly { readonly origin: ExternalSkillOrigin; readonly project: readonly string[]; readonly person: readonly string[] }[] = [
  { origin: SkillOrigin.Dsh, project: [".dsh/skills"], person: [".dsh/skills"] },
  { origin: SkillOrigin.Agents, project: [".agents/skills"], person: [".agents/skills"] },
  { origin: SkillOrigin.Antigravity, project: [".agent/skills"], person: [".gemini/config/skills", ".gemini/antigravity/skills"] },
  { origin: SkillOrigin.Claude, project: [".claude/skills"], person: [".claude/skills"] },
  { origin: SkillOrigin.Codex, project: [".codex/skills"], person: [] },
];

const isFolder = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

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

function withOsHome(external: IExternalSkillRoots | undefined): IExternalSkillRoots | undefined {
  if (external?.home !== "~") {
    return external;
  }
  const codexHome = external.codexHome ?? process.env["CODEX_HOME"];
  return { ...external, home: homedir(), ...(codexHome === undefined || codexHome === "" ? {} : { codexHome }) };
}

export interface INamedSkillRead extends ISkillRead {
  readonly folder: string;
}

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

export function skillHash(skill: AiSkill): string {
  return createHash("sha256").update(JSON.stringify(skill)).digest("hex").slice(0, 12);
}

export interface ISkillFolderEntry extends ISkillEntry {
  readonly skill: AiSkill;
  readonly directory: string;
  readonly origin?: ExternalSkillOrigin;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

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

function allowedToolsOf(value: unknown, path: string): string[] {
  if (typeof value === "string") {
    return value.split(/[\s,]+/).filter((name) => name !== "");
  }
  if (Array.isArray(value) && value.every((name) => typeof name === "string")) {
    return value as string[];
  }
  throw new SkillRefused(path, "allowed-tools is a string of tool names or a list of them");
}

function pathsOf(value: unknown, path: string): string[] {
  if (typeof value === "string") {
    return value.split(",").map((glob) => glob.trim()).filter((glob) => glob !== "");
  }
  if (Array.isArray(value) && value.every((glob) => typeof glob === "string")) {
    return value as string[];
  }
  throw new SkillRefused(path, "paths is a string of globs or a list of them");
}

function mappingOf(value: unknown, key: string, path: string): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new SkillRefused(path, `${key} is a mapping`);
}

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

export interface ISkillRead {
  readonly skill: AiSkill;
  readonly warnings: readonly ISkillRefusal[];
}

export function readSkillFolder(folder: string): ISkillRead {
  const path = join(folder, "SKILL.md");
  const attached = readSkillFiles(folder);
  const read = readSkillText(readFileSync(path, "utf8"), path, folder, attached.files);
  return { skill: read.skill, warnings: [...read.warnings, ...attached.skipped] };
}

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
  const unknown = Object.keys(data).filter((key) => !READ_FIELDS.has(key) && !LATER_FIELDS.has(key) && !ECOSYSTEM_FIELDS.has(key));
  if (unknown.length > 0) {
    warn(`front matter ${unknown.map((key) => `"${key}"`).join(", ")} ${unknown.length === 1 ? "is not a skill field and is" : "are not skill fields and are"} ignored`);
  }
  if (data["tools"] !== undefined && (!Array.isArray(data["tools"]) || data["tools"].some((tool) => typeof tool !== "string" || !SKILL_NAME.test(tool)))) {
    warn(`front matter "tools" is not a list of tool names and is ignored`);
  }
  const hiddenTools = data["hidden_when_tools_loaded"];
  const hiddenValid = Array.isArray(hiddenTools) && hiddenTools.every((tool) => typeof tool === "string" && tool.trim() !== "");
  if (hiddenTools !== undefined && !hiddenValid) {
    warn(`front matter "hidden_when_tools_loaded" is not a list of tool names and is ignored`);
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
    ...(hiddenValid ? { hiddenWhenToolsLoaded: hiddenTools as string[] } : {}),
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

export function skillToolsOf(markdown: string): string[] {
  const tools = parseSkillMarkdown(markdown).data["tools"];
  return Array.isArray(tools) ? tools.filter((tool): tool is string => typeof tool === "string" && SKILL_NAME.test(tool)) : [];
}

export function loadSkillFolder(folder: string): AiSkill {
  return readSkillFolder(folder).skill;
}

export interface IDynamicContext {
  readonly allow: readonly string[];
  readonly timeoutMs?: number;
  readonly maxChars?: number;
}

export const DYNAMIC_COMMAND_LIMITS = { timeoutMs: 10_000, maxChars: 20_000 } as const;

const escapedPattern = (pattern: string): string => pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");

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

export class SkillsFiles extends Service {
  private readonly folders = new Set<string>();
  private readonly rereads = new Set<() => void>();

  constructor(ctx: Context) {
    super(ctx, "skillsFiles");
  }

  get directory(): string | null {
    return [...this.folders][0] ?? null;
  }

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

  owns(directory: string): boolean {
    return underAny(directory, this.folders);
  }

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

export function joinUserSkills(ctx: Context, roots: readonly string[], reread: () => void): void {
  const service = ctx.get("skillsFiles") ?? new SkillsFiles(ctx);
  ctx.effect(() => service.join(roots, reread));
}


export function skillSnapshot(name: string, skillMd: string, files: Readonly<Record<string, string>>, legacyHash: string): Record<string, unknown> {
  return { name, skillMd, files: { ...files }, legacyHash };
}

export function skillFolderSnapshot(folder: string, skill: AiSkill): Record<string, unknown> {
  return skillSnapshot(skill.name, readFileSync(join(folder, "SKILL.md"), "utf8"), readSkillFiles(folder).files, skillHash(skill));
}

const OWN_WRITES_KEY = Symbol.for("agent-harness.plugin-skills.own-writes");
const OWN_WRITES: Map<string, { readonly text: string; readonly at: number }> = ((globalThis as Record<symbol, unknown>)[OWN_WRITES_KEY] ??= new Map()) as Map<string, { readonly text: string; readonly at: number }>;
const HANDED_KEY = Symbol.for("agent-harness.plugin-skills.handed");
const HANDED: Map<string, string> = ((globalThis as Record<symbol, unknown>)[HANDED_KEY] ??= new Map()) as Map<string, string>;
const OWN_WRITE_MS = 10_000;

export function noteOwnSkillWrite(path: string, text: string): void {
  OWN_WRITES.set(resolve(path), { text, at: Date.now() });
}

export function takeOwnSkillWrite(path: string, text: string, now: number = Date.now()): boolean {
  const key = resolve(path);
  const own = OWN_WRITES.get(key);
  if (own === undefined || own.text !== text || now - own.at >= OWN_WRITE_MS) {
    return false;
  }
  OWN_WRITES.delete(key);
  return true;
}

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
    const roots = [...claudeSkillRoots(options.claude).map((dir): ISkillRoot => ({ dir, origin: SkillOrigin.Claude })), ...externalSkillRoots(withOsHome(options.external))];
    const originOfRoot = new Map<string, ExternalSkillOrigin>();
    for (const root of roots) {
      if (!originOfRoot.has(resolve(root.dir))) {
        originOfRoot.set(resolve(root.dir), root.origin);
      }
    }
    const directories = [...configured, ...[...originOfRoot.keys()].filter((dir) => !configured.some((own) => resolve(own) === dir))];
    const originOfFolder = (folder: string): ExternalSkillOrigin | undefined => originOfRoot.get(resolve(dirname(folder))) ?? originOfRoot.get(resolve(folder));
    const watched = directories.flatMap((directory) => [directory, ...skillFolders(directory).flatMap((folder) => [folder, ...nestedFolders(folder)])]);
    const files = new LastGoodSet<string, AiSkill, ISkillRefusal>({
      announce: (refusal) => {
        console.warn(`skill refused: ${refusal.message}`);
        ctx.emit("skills/refused", refusal);
      },
    });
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
      joinUserSkills(ctx, configured, () => void ctx.fiber.restart());
      recordSkillReloads(ctx, reads.filter((read) => underAny(read.folder, configured)).map((read) => ({ folder: read.folder, skill: read.skill })));
    }
  },
});
