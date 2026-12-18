import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";

import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { IToolCall } from "@agent-harness/kernel";
import type { IScriptToolsService, ISkillWriterService, SkillWriterScope } from "@agent-harness/agent";
import { Service } from "@deepseek-ai/cordis";

import { SKILL_FILE_LIMITS, joinUserSkills, parseSkillMarkdown, noteOwnSkillWrite, readSkillFiles, readSkillFolder, recordSkillReloads, registerSkill, skillFolderSnapshot, skillFolders, skillToolsOf } from "./Directory";
import type { ISkillRead } from "./Directory";

/**
 * Plugin `skills-authored`: the skills the model writes for the person, and the tool that writes them.
 *
 * `directory` is the person's own skills folder (made if missing). Each skill folder in it is registered when the plugin starts, like `skills-directory`, and the
 * `skill_write` tool adds one **live**: it writes `<directory>/<name>/SKILL.md`, reads it back through the same loader as every skill (a file that does not load
 * is removed again and the reason is the error), and registers it, so the next turn lists it and `$name` and `/name` reach it, with no restart. It asks a person
 * before every call (it is a write tool, never unasked), and it never replaces a skill: a name already taken, by a folder or by another source, is refused.
 *
 * The folder is the person's own: `skills.put` of the host writes it through the same writer (`writeSkillFolder`), and every skill written or edited here is
 * kept in the version history (kind `skill`, key the skill name).
 */

export interface ISkillsAuthoredOptions {
  /** The folder the model's skills live in. */
  readonly directory: string;
  /** A fixed project root for every session (default: the working folder of the session of the call). Plain data. */
  readonly projectRoot?: string | null;
}

export const SKILL_WRITE_TOOL = "skill_write";
export const SKILL_READ_TOOL = "skill_read";
/** The ops of `skill_read`: `list` (default) and `get`. */
export const SkillReadOp = { List: "list", Get: "get" } as const;
export type SkillReadOp = (typeof SkillReadOp)[keyof typeof SkillReadOp];
/** The name of a skill the model or `skills.put` writes: lowercase words joined by single hyphens. */
export const SKILL_NAME_RULE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const LOADING = new Set(["on_demand", "inline"]);

const str = (input: Readonly<Record<string, unknown>>, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A front-matter value on one line, quoted so a colon or a quote in the text cannot change the document. */
const quoted = (text: string): string => JSON.stringify(text.replace(/\s+/g, " ").trim());

export function skillMarkdown(input: { readonly name: string; readonly description: string; readonly whenToUse: string; readonly loading: string; readonly body: string; readonly modelInvocable?: boolean; readonly userInvocable?: boolean; readonly tools?: readonly string[] }): string {
  return [
    "---",
    `name: ${input.name}`,
    `description: ${quoted(input.description)}`,
    ...(input.whenToUse === "" ? [] : [`when_to_use: ${quoted(input.whenToUse)}`]),
    `loading: ${input.loading}`,
    ...(input.tools === undefined || input.tools.length === 0 ? [] : [`tools: ${JSON.stringify(input.tools)}`]),
    ...(input.modelInvocable === false ? ["disable-model-invocation: true"] : []),
    ...(input.userInvocable === false ? ["user-invocable: false"] : []),
    "---",
    input.body.endsWith("\n") ? input.body : `${input.body}\n`,
  ].join("\n");
}

/** A path inside a skill folder, with `/` in it and no way out: the refusal, or null. */
function pathRefusal(path: string): string | null {
  const clean = normalize(path).replaceAll("\\", "/");
  if (path === "" || isAbsolute(path) || clean.startsWith("../") || clean === ".." || clean.split("/").includes("..")) {
    return `"${path}" is not a path inside the skill's folder`;
  }
  if (clean === "SKILL.md") {
    return "SKILL.md is the skill itself, not an attached file";
  }
  return null;
}

/** Why the files cannot be attached (the same caps the loader applies, but refused here instead of left out), or null. */
function filesRefusal(files: Readonly<Record<string, string>>): string | null {
  const names = Object.keys(files);
  if (names.length > SKILL_FILE_LIMITS.files) {
    return `a skill attaches at most ${SKILL_FILE_LIMITS.files} files`;
  }
  let total = 0;
  for (const name of names) {
    const why = pathRefusal(name);
    if (why !== null) {
      return why;
    }
    const size = Buffer.byteLength(files[name] ?? "", "utf8");
    if (size > SKILL_FILE_LIMITS.fileBytes) {
      return `"${name}" is ${size} bytes, over ${SKILL_FILE_LIMITS.fileBytes}`;
    }
    total += size;
  }
  return total > SKILL_FILE_LIMITS.totalBytes ? `the files are over ${SKILL_FILE_LIMITS.totalBytes} bytes` : null;
}

const posix = (path: string): string => normalize(path).replaceAll("\\", "/");

/**
 * The one writer of a skill folder, shared by `skill_write` and `skills.put`: writes `SKILL.md` and `files` (path to text) into `<directory>/<name>`, removes
 * the text files it had that `files` does not name, and reads the folder back through the loader of every skill. A folder that does not load (or whose
 * front matter names another skill) is put back as it was (or removed when it is new) and the reason is thrown. It writes only; registering is the caller's.
 */
export function writeSkillFolder(directory: string, name: string, skillMd: string, files: Readonly<Record<string, string>>): ISkillRead {
  const refusal = filesRefusal(files);
  if (refusal !== null) {
    throw new Error(refusal);
  }
  const folder = join(resolve(directory), name);
  const existed = existsSync(join(folder, "SKILL.md"));
  const before = existed ? { skillMd: readFileSync(join(folder, "SKILL.md"), "utf8"), files: readSkillFiles(folder).files } : null;
  const put = (text: Readonly<Record<string, string>>, markdown: string): void => {
    mkdirSync(folder, { recursive: true });
    for (const [path, content] of Object.entries(text)) {
      const target = join(folder, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
    writeFileSync(join(folder, "SKILL.md"), markdown, "utf8");
  };
  const wanted = new Set(Object.keys(files).map(posix));
  try {
    put(files, skillMd);
    for (const old of Object.keys(before?.files ?? {})) {
      if (!wanted.has(posix(old))) {
        rmSync(join(folder, old), { force: true });
      }
    }
    const read = readSkillFolder(folder);
    if (read.skill.name !== name) {
      throw new Error(`the front matter names the skill "${read.skill.name}", not "${name}"`);
    }
    noteOwnSkillWrite(join(folder, "SKILL.md"), skillMd);
    return read;
  } catch (error) {
    if (before === null) {
      rmSync(folder, { recursive: true, force: true });
    } else {
      for (const path of Object.keys(files)) {
        if (!(path in before.files)) {
          rmSync(join(folder, path), { force: true });
        }
      }
      put(before.files, before.skillMd);
    }
    throw new Error(`the skill did not load: ${reason(error)}`);
  }
}

type SkillEntry = Parameters<typeof registerSkill>[1];
type Input = Readonly<Record<string, unknown>>;

/** What `skill_write` and the `skill-writer` service both ask of the one writer (`write` below). */
interface IWriteRequest {
  readonly op: "create" | "edit";
  readonly scope: SkillWriterScope;
  readonly root: string | null;
  readonly name: string;
  readonly description?: string;
  readonly whenToUse?: string;
  readonly body?: string;
  readonly loading: string;
  readonly modelInvocable?: boolean;
  readonly userInvocable?: boolean;
  readonly tools: readonly string[];
  readonly files?: Readonly<Record<string, string>>;
  readonly author: string | null;
}

interface IPlan {
  readonly dir: string;
  readonly folder: string;
  readonly skillMd: string;
  readonly files: Readonly<Record<string, string>>;
}

export const PROJECT_SKILLS_SUBDIR = [".agent-harness", "skills"] as const;

const SCOPES: readonly string[] = ["user", "project"];

/** A SKILL.md from front matter data and a body (the edit path keeps every key it does not change). */
const markdownOf = (data: Record<string, unknown>, body: string): string => `---\n${Bun.YAML.stringify(data, null, 2).trimEnd()}\n---\n${body.endsWith("\n") ? body : `${body}\n`}`;

class SkillWriterService extends Service implements ISkillWriterService {
  constructor(
    ctx: ConstructorParameters<typeof Service>[0],
    private readonly impl: {
      create: ISkillWriterService["create"];
      remove: ISkillWriterService["remove"];
      unlinkTool: ISkillWriterService["unlinkTool"];
      has: ISkillWriterService["has"];
    },
  ) {
    super(ctx, "skill-writer");
  }
  create(input: Parameters<ISkillWriterService["create"]>[0]): ReturnType<ISkillWriterService["create"]> {
    return this.impl.create(input);
  }
  remove(input: Parameters<ISkillWriterService["remove"]>[0]): Promise<void> {
    return this.impl.remove(input);
  }
  unlinkTool(input: Parameters<ISkillWriterService["unlinkTool"]>[0]): ReturnType<ISkillWriterService["unlinkTool"]> {
    return this.impl.unlinkTool(input);
  }
  has(name: string, scope: SkillWriterScope, projectRoot: string | null): boolean {
    return this.impl.has(name, scope, projectRoot);
  }
}

export default definePlugin<ISkillsAuthoredOptions>({
  name: "skills-authored",
  inject: ["tools", "skills", "commands"],
  capabilities: [PluginCapability.ContributeTools, PluginCapability.ContributeSkills, PluginCapability.ContributeCommands],
  apply(ctx, options) {
    const directory = resolve(options.directory);
    mkdirSync(directory, { recursive: true });
    const registered = new Map<string, () => void>();
    const register = (skill: SkillEntry): void => {
      registered.get(skill.name)?.();
      registered.set(skill.name, registerSkill(ctx, skill, skill.name));
    };
    const unregister = (name: string): void => {
      registered.get(name)?.();
      registered.delete(name);
    };
    // every folder of one skills directory read again: an edited skill replaces its registration, so a write shows at once (this plugin is not watched)
    const loadDir = (dir: string, announce: boolean): { folder: string; skill: SkillEntry }[] => {
      const loaded: { folder: string; skill: SkillEntry }[] = [];
      for (const folder of skillFolders(dir)) {
        try {
          const { skill, warnings } = readSkillFolder(folder);
          register(skill);
          loaded.push({ folder, skill });
          for (const warning of announce ? warnings : []) {
            console.warn(`skill warning: ${warning.message}`);
          }
        } catch (error) {
          console.warn(`skill refused: ${folder}: ${reason(error)}`);
        }
      }
      return loaded;
    };
    joinUserSkills(ctx, [directory], () => void loadDir(directory, false));
    recordSkillReloads(ctx, loadDir(directory, true));

    /** The working folder of a conversation (what the file tools report as theirs), as the script tools plugin finds it. Null when no tool says. */
    const sessionFolder = (conversationId: string | null): string | null => {
      if (conversationId === null) {
        return null;
      }
      for (const id of ctx.tools.ids()) {
        const workspace = ctx.tools.get(id)?.workspace;
        if (workspace !== undefined) {
          try {
            return workspace({ conversationId });
          } catch {
            // a tool that cannot say its folder: ask the next
          }
        }
      }
      return null;
    };
    const rootOf = (call: IToolCall | undefined): string | null => {
      if (options.projectRoot !== undefined) {
        return options.projectRoot;
      }
      const id = call?.extras?.["conversationId"];
      return typeof id === "string" ? sessionFolder(id) : null;
    };
    const dirOf = (scope: SkillWriterScope, root: string | null): string => {
      if (scope === "user") {
        return directory;
      }
      if (root === null) {
        throw new Error("the project scope is not available: this session has no project");
      }
      return join(resolve(root), ...PROJECT_SKILLS_SUBDIR);
    };
    // a project's skills are registered the first time a call names its root (a project is not known when the plugin starts)
    const projectsLoaded = new Set<string>();
    const ready = (scope: SkillWriterScope, root: string | null): string => {
      const dir = dirOf(scope, root);
      if (scope === "project" && !projectsLoaded.has(dir) && existsSync(dir)) {
        projectsLoaded.add(dir);
        loadDir(dir, true);
      }
      return dir;
    };
    const refresh = (): void => ctx.get("skillsFiles")?.refresh();
    const scriptTools = (): IScriptToolsService | undefined => ctx.get("script-tools") as IScriptToolsService | undefined;
    const record = async (scope: SkillWriterScope, name: string, content: Record<string, unknown> | null, author: string | null): Promise<void> => {
      const versions = ctx.get("versions");
      if (versions === undefined || scope !== "user") {
        return;
      }
      try {
        await versions.record("skill", name, content, { author, source: "tool" });
      } catch (error) {
        console.warn(`skill history could not record '${name}': ${reason(error)}`);
      }
    };
    const taken = (name: string, root: string | null): boolean =>
      ctx.skills.has(name) || existsSync(join(directory, name)) || (root !== null && existsSync(join(dirOf("project", root), name)));

    /** Check a request and build what is written; nothing is touched. Throws the reason. */
    const plan = (req: IWriteRequest): IPlan => {
      if (!SKILL_NAME_RULE.test(req.name)) {
        throw new Error(`"${req.name}" is not a skill name: lowercase words joined by single hyphens`);
      }
      if (req.loading !== "" && !LOADING.has(req.loading)) {
        throw new Error(`loading is on_demand or inline, not "${req.loading}"`);
      }
      const dir = ready(req.scope, req.root);
      const folder = join(dir, req.name);
      if (req.op === "create") {
        const description = (req.description ?? "").trim();
        const body = (req.body ?? "").trim();
        if (description === "" || body === "") {
          throw new Error("a skill needs a description and a body");
        }
        if (taken(req.name, req.root)) {
          throw new Error(`a skill named ${req.name} exists; choose another name, nothing is replaced (use op edit to change your own skill)`);
        }
        const skillMd = skillMarkdown({ name: req.name, description, whenToUse: (req.whenToUse ?? "").trim(), loading: req.loading || "on_demand", body, modelInvocable: req.modelInvocable !== false, userInvocable: req.userInvocable !== false, tools: req.tools });
        return { dir, folder, skillMd, files: { ...req.files } };
      }
      if (!existsSync(join(folder, "SKILL.md"))) {
        throw new Error(`no skill named ${req.name} in your own ${req.scope} skills; only a skill you own is edited`);
      }
      const { data, body: oldBody } = parseSkillMarkdown(readFileSync(join(folder, "SKILL.md"), "utf8"));
      const next: Record<string, unknown> = { ...data, name: req.name };
      const flat = (value: string): string => value.trim().replace(/\s+/g, " ");
      if (req.description !== undefined) {
        next["description"] = flat(req.description);
      }
      if (req.whenToUse !== undefined) {
        next["when_to_use"] = flat(req.whenToUse);
      }
      if (req.loading !== "") {
        next["loading"] = req.loading;
      }
      for (const [given, key, flag] of [[req.modelInvocable === undefined ? undefined : !req.modelInvocable, "disable-model-invocation", true], [req.userInvocable === undefined ? undefined : !req.userInvocable, "user-invocable", false]] as const) {
        if (given !== undefined) {
          if (given) {
            next[key] = flag;
          } else {
            delete next[key];
          }
        }
      }
      const body = req.body !== undefined ? req.body.trim() : oldBody.trim();
      if (body === "" || (typeof next["description"] === "string" && next["description"] === "")) {
        throw new Error("a skill needs a description and a body");
      }
      // files given are added or replaced; the others stay
      return { dir, folder, skillMd: markdownOf(next, body), files: { ...readSkillFiles(folder).files, ...req.files } };
    };

    /** Write a planned skill, register it, record it and refresh the list. */
    const commit = async (planned: IPlan, name: string, scope: SkillWriterScope, author: string | null): Promise<SkillEntry> => {
      const { skill } = writeSkillFolder(planned.dir, name, planned.skillMd, planned.files);
      register(skill);
      await record(scope, name, skillFolderSnapshot(planned.folder, skill), author);
      refresh();
      return skill;
    };

    const removeSkill = async (scope: SkillWriterScope, root: string | null, name: string, author: string | null): Promise<void> => {
      const folder = join(ready(scope, root), name);
      if (!SKILL_NAME_RULE.test(name) || !existsSync(join(folder, "SKILL.md"))) {
        throw new Error(`no skill named ${name} in your own ${scope} skills; only a skill you own is deleted`);
      }
      rmSync(folder, { recursive: true, force: true });
      unregister(name);
      await record(scope, name, null, author);
      refresh();
    };

    const unlinkTool = async (input: { name: string; skill: string; scope: SkillWriterScope; projectRoot: string | null }): Promise<{ removed: boolean }> => {
      const dir = ready(input.scope, input.projectRoot);
      const folder = join(dir, input.skill);
      const path = join(folder, "SKILL.md");
      if (!SKILL_NAME_RULE.test(input.skill) || !existsSync(path)) {
        return { removed: false };
      }
      const { data, body } = parseSkillMarkdown(readFileSync(path, "utf8"));
      const listed = skillToolsOf(readFileSync(path, "utf8"));
      if (!listed.includes(input.name)) {
        return { removed: false };
      }
      const next = { ...data };
      const rest = listed.filter((tool) => tool !== input.name);
      if (rest.length === 0) {
        delete next["tools"];
      } else {
        next["tools"] = rest;
      }
      await commit({ dir, folder, skillMd: markdownOf(next, body.trim()), files: readSkillFiles(folder).files }, input.skill, input.scope, null);
      return { removed: true };
    };

    const service = new SkillWriterService(ctx, {
      create: async (input) => {
        const planned = plan({ op: "create", scope: input.scope, root: input.projectRoot, name: input.name, description: input.description, whenToUse: input.whenToUse, body: input.body, loading: "", tools: input.tools ?? [], files: input.files, author: input.author });
        await commit(planned, input.name, input.scope, input.author);
        return { folder: planned.folder };
      },
      remove: (input) => removeSkill(input.scope, input.projectRoot, input.name, null),
      unlinkTool,
      has: (name, scope, root) => existsSync(join(ready(scope, root), name, "SKILL.md")),
    });
    void service;

    const stringMap = (value: unknown, key: string): Record<string, string> | undefined => {
      if (value === undefined) {
        return undefined;
      }
      if (typeof value !== "object" || value === null || Array.isArray(value) || Object.values(value).some((text) => typeof text !== "string")) {
        throw new Error(`${key} is an object of file path to text`);
      }
      return value as Record<string, string>;
    };
    const toolsOf = (value: unknown): { name: string; manifest: Record<string, unknown>; source: string }[] => {
      if (!Array.isArray(value)) {
        throw new Error("tools is a list of {name, manifest, source}");
      }
      return value.map((item) => {
        const tool = item as Record<string, unknown> | null;
        if (tool === null || typeof tool !== "object" || typeof tool["name"] !== "string" || typeof tool["source"] !== "string" || typeof tool["manifest"] !== "object" || tool["manifest"] === null) {
          throw new Error("each tool is {name, manifest, source}");
        }
        if (!SKILL_NAME_RULE.test(tool["name"])) {
          throw new Error(`"${tool["name"]}" is not a tool name: lowercase words joined by single hyphens`);
        }
        return { name: tool["name"], manifest: tool["manifest"] as Record<string, unknown>, source: tool["source"] };
      });
    };

    const scopesOf = (given: string, root: string | null): SkillWriterScope[] => {
      if (given === "") {
        return root === null ? ["user"] : ["user", "project"];
      }
      if (!SCOPES.includes(given)) {
        throw new Error(`scope is "user" or "project", not "${given}"`);
      }
      return [given as SkillWriterScope];
    };
    /** The skill folders of one scope, read by the loader every skill goes through (the registry `skills.list` and `skills.get` answer from holds the same skills). */
    const ownOf = (scope: SkillWriterScope, root: string | null): { name: string; scope: SkillWriterScope; folder: string; skill: SkillEntry }[] =>
      skillFolders(ready(scope, root)).flatMap((folder) => {
        try {
          const { skill } = readSkillFolder(folder);
          return [{ name: skill.name, scope, folder, skill }];
        } catch {
          return [];
        }
      });

    ctx.tools.register(
      SKILL_READ_TOOL,
      {
        description:
          "Read the skills of the person's own. `op` `list` (default): name, description, `when_to_use`, loading and scope of each. `get`: one skill by `name`, with its body and files. " +
          "`scope` `user` or `project`; a list without it shows both, a get without it looks in `user`, then `project`.",
        access: "read",
        inputSchema: {
          type: "object",
          properties: {
            op: { type: "string", enum: [SkillReadOp.List, SkillReadOp.Get], description: "`list` (default) or `get`." },
            name: { type: "string", description: "For `get`: the skill's name." },
            scope: { type: "string", enum: ["user", "project"], description: "`user` or `project`." },
          },
        },
        handler: async (input: Input, call) => {
          const op = str(input, "op") || SkillReadOp.List;
          const root = rootOf(call);
          if (op === SkillReadOp.List) {
            const items = scopesOf(str(input, "scope"), root).flatMap((scope) => ownOf(scope, root));
            return JSON.stringify({ items: items.map(({ name, scope, skill }) => ({ name, description: skill.description, when_to_use: skill.whenToUse ?? "", loading: skill.loading, scope })) });
          }
          if (op !== SkillReadOp.Get) {
            throw new Error(`op is list or get, not "${op}"`);
          }
          const name = str(input, "name");
          const found = scopesOf(str(input, "scope"), root)
            .flatMap((scope) => ownOf(scope, root))
            .find((one) => one.name === name);
          if (found === undefined) {
            throw new Error(`no skill named ${name} in your own skills`);
          }
          const text = readFileSync(join(found.folder, "SKILL.md"), "utf8");
          const { skill } = found;
          return JSON.stringify({
            name,
            scope: found.scope,
            description: skill.description,
            when_to_use: skill.whenToUse ?? "",
            loading: skill.loading,
            disable_model_invocation: skill.disableModelInvocation === true,
            user_invocable: skill.userInvocable !== false,
            tools: skillToolsOf(text),
            body: parseSkillMarkdown(text).body.trim(),
            files: readSkillFiles(found.folder).files,
          });
        },
      },
      ctx,
    );

    ctx.tools.register(
      SKILL_WRITE_TOOL,
      {
        description:
          "Create, edit or delete a skill of the person's own. `op` `create` (default) makes a new skill; `edit` changes one the person owns (a field you leave out stays; `files` are added or replaced); `delete` removes one (its script tools stay, unlinked). " +
          "`scope` `user` (default) or `project` (the session's workspace, `.agent-harness/skills`). `description` and `when_to_use` are what is read to choose the skill, so keep them specific; `body` is what the skill tells you to do. " +
          "`files` (path to text, such as `scripts/run.ts`) attach to the skill. On create, `tools` (`{name, manifest, source}` each, as in `tool_write`) writes the skill's own script tools too, all or nothing. Create refuses a taken name.",
        access: "write",
        inputSchema: {
          type: "object",
          properties: {
            op: { type: "string", enum: ["create", "edit", "delete"], description: "`create` (default), `edit` or `delete`." },
            name: { type: "string", description: "Lowercase words joined by hyphens, such as `release-notes`." },
            scope: { type: "string", enum: ["user", "project"], description: "`user` (default) or `project`." },
            description: { type: "string", description: "One or two sentences: what the skill does." },
            when_to_use: { type: "string", description: "When to use it: what the person asks for." },
            body: { type: "string", description: "The instructions, in markdown." },
            loading: { type: "string", enum: ["on_demand", "inline"], description: "`on_demand` (default) lists it and loads the body when used." },
            disable_model_invocation: { type: "boolean", description: "True: only the person calls it (`/name`); you do not." },
            user_invocable: { type: "boolean", description: "False: only you call it; the person has no `/name`." },
            files: { type: "object", additionalProperties: { type: "string" }, description: "Files beside SKILL.md: path to text (scripts go under `scripts/`)." },
            tools: {
              type: "array",
              description: "On create: script tools written with the skill.",
              items: { type: "object", properties: { name: { type: "string" }, manifest: { type: "object" }, source: { type: "string" } }, required: ["name", "manifest", "source"] },
            },
          },
          required: ["name"],
        },
        handler: async (input: Input, call) => {
          const op = str(input, "op") || "create";
          const name = str(input, "name");
          const scope = str(input, "scope") || "user";
          if (op !== "create" && op !== "edit" && op !== "delete") {
            throw new Error(`op is create, edit or delete, not "${op}"`);
          }
          if (!SCOPES.includes(scope)) {
            throw new Error(`scope is "user" or "project", not "${scope}"`);
          }
          const where = scope as SkillWriterScope;
          const root = rootOf(call);
          const author = typeof call.extras?.conversationId === "string" ? call.extras.conversationId : null;
          if (op === "delete") {
            await removeSkill(where, root, name, author);
            const cleared = (await scriptTools()?.unlinkSkill?.(name, where, root)) ?? [];
            return `deleted skill ${name}; ${cleared.length === 0 ? "no script tool was linked to it" : `its script tools stay, and their skill link is cleared: ${cleared.join(", ")}`}`;
          }
          if (op === "edit" && input["tools"] !== undefined) {
            throw new Error("tools are not changed here: use tool_write to change a script tool");
          }
          const tools = input["tools"] === undefined ? [] : toolsOf(input["tools"]);
          const text = (key: string): string | undefined => (typeof input[key] === "string" ? (input[key] as string) : undefined);
          const planned = plan({
            op,
            scope: where,
            root,
            name,
            ...(text("description") === undefined ? {} : { description: text("description") }),
            ...(text("when_to_use") === undefined ? {} : { whenToUse: text("when_to_use") }),
            ...(text("body") === undefined ? {} : { body: text("body") }),
            loading: str(input, "loading"),
            ...(typeof input["disable_model_invocation"] === "boolean" ? { modelInvocable: input["disable_model_invocation"] !== true } : op === "create" ? { modelInvocable: true } : {}),
            ...(typeof input["user_invocable"] === "boolean" ? { userInvocable: input["user_invocable"] } : {}),
            tools: tools.map((tool) => tool.name),
            files: stringMap(input["files"], "files"),
            author,
          });
          let made: string[] = [];
          if (tools.length > 0) {
            const service = scriptTools();
            if (service?.createTools === undefined || service.deleteTools === undefined) {
              throw new Error("the script tools plugin is not mounted");
            }
            made = await service.createTools(where, root, tools.map((tool) => ({ manifest: { ...tool.manifest, name: tool.name }, source: tool.source })), author, name);
          }
          try {
            await commit(planned, name, where, author);
          } catch (error) {
            if (made.length > 0) {
              try {
                await scriptTools()?.deleteTools?.(where, root, made);
              } catch (undo) {
                console.warn(`skill_write could not remove the tools of '${name}' again: ${reason(undo)}`);
              }
            }
            throw error;
          }
          return `${op === "create" ? "created" : "edited"} skill ${name} in ${planned.folder}${made.length === 0 ? "" : ` with script tools ${made.join(", ")}`}; it is listed now and is called with $${name} or /${name}`;
        },
      },
      ctx,
    );
  },
});
