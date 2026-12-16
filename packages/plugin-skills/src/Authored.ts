import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";

import { definePlugin } from "@agent-harness/kernel";

import { SKILL_FILE_LIMITS, joinUserSkills, noteOwnSkillWrite, readSkillFiles, readSkillFolder, recordSkillReloads, registerSkill, skillFolderSnapshot, skillFolders } from "./Directory";
import type { ISkillRead } from "./Directory";

/**
 * Plugin `skills-authored`: the skills the model writes for the person, and the tool that writes them.
 *
 * `directory` is the person's own skills folder (made if missing). Each skill folder in it is registered when the plugin starts, like `skills-directory`, and the
 * `skill_create` tool adds one **live**: it writes `<directory>/<name>/SKILL.md`, reads it back through the same loader as every skill (a file that does not load
 * is removed again and the reason is the error), and registers it, so the next turn lists it and `$name` and `/name` reach it, with no restart. It asks a person
 * before every call (it is a write tool, never unasked), and it never replaces a skill: a name already taken, by a folder or by another source, is refused.
 *
 * The folder is the person's own: `skills.put` of the host writes it through the same writer (`writeSkillFolder`), and every skill written or edited here is
 * kept in the version history (kind `skill`, key the skill name).
 */

export interface ISkillsAuthoredOptions {
  /** The folder the model's skills live in. */
  readonly directory: string;
}

export const SKILL_CREATE_TOOL = "skill_create";
/** The name of a skill the model or `skills.put` writes: lowercase words joined by single hyphens. */
export const SKILL_NAME_RULE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const LOADING = new Set(["on_demand", "inline"]);

const str = (input: Readonly<Record<string, unknown>>, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A front-matter value on one line, quoted so a colon or a quote in the text cannot change the document. */
const quoted = (text: string): string => JSON.stringify(text.replace(/\s+/g, " ").trim());

export function skillMarkdown(input: { readonly name: string; readonly description: string; readonly whenToUse: string; readonly loading: string; readonly body: string; readonly modelInvocable?: boolean; readonly userInvocable?: boolean }): string {
  return [
    "---",
    `name: ${input.name}`,
    `description: ${quoted(input.description)}`,
    ...(input.whenToUse === "" ? [] : [`when_to_use: ${quoted(input.whenToUse)}`]),
    `loading: ${input.loading}`,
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
 * The one writer of a skill folder, shared by `skill_create` and `skills.put`: writes `SKILL.md` and `files` (path to text) into `<directory>/<name>`, removes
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

export default definePlugin<ISkillsAuthoredOptions>({
  name: "skills-authored",
  inject: ["tools", "skills", "commands"],
  apply(ctx, options) {
    const directory = resolve(options.directory);
    mkdirSync(directory, { recursive: true });
    const registered = new Map<string, () => void>();
    const register = (skill: Parameters<typeof registerSkill>[1]): void => {
      registered.get(skill.name)?.();
      registered.set(skill.name, registerSkill(ctx, skill, skill.name));
    };
    // every folder read again: an edited skill replaces its registration, so a write shows at once (this plugin is not watched)
    const load = (announce: boolean): { folder: string; skill: Parameters<typeof registerSkill>[1] }[] => {
      const loaded: { folder: string; skill: Parameters<typeof registerSkill>[1] }[] = [];
      for (const folder of skillFolders(directory)) {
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
    joinUserSkills(ctx, [directory], () => void load(false));
    recordSkillReloads(ctx, load(true));
    ctx.tools.register(
      SKILL_CREATE_TOOL,
      {
        description:
          "Create a skill for the person: a SKILL.md they and you can call later. `description` and `when_to_use` are what is read to choose it, so keep them specific; " +
          "`body` is what the skill tells you to do. Refuses a name that is taken. A person approves every call.",
        access: "write",
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", description: "Lowercase words joined by hyphens, such as `release-notes`." },
            description: { type: "string", description: "One or two sentences: what the skill does." },
            when_to_use: { type: "string", description: "When to use it: what the person asks for." },
            body: { type: "string", description: "The instructions, in markdown." },
            loading: { type: "string", enum: ["on_demand", "inline"], description: "`on_demand` (default) lists it and loads the body when used." },
            disable_model_invocation: { type: "boolean", description: "True: only the person calls it (`/name`); you do not." },
            user_invocable: { type: "boolean", description: "False: only you call it; the person has no `/name`." },
          },
          required: ["name", "description", "body"],
        },
        handler: async (input, call) => {
          const name = str(input, "name");
          const description = str(input, "description");
          const body = str(input, "body");
          const loading = str(input, "loading") || "on_demand";
          if (!SKILL_NAME_RULE.test(name)) {
            throw new Error(`"${name}" is not a skill name: lowercase words joined by single hyphens`);
          }
          if (description === "" || body === "") {
            throw new Error("a skill needs a description and a body");
          }
          if (!LOADING.has(loading)) {
            throw new Error(`loading is on_demand or inline, not "${loading}"`);
          }
          const folder = join(directory, name);
          if (existsSync(folder) || ctx.skills.has(name)) {
            throw new Error(`a skill named ${name} exists; choose another name, nothing is replaced`);
          }
          const { skill } = writeSkillFolder(directory, name, skillMarkdown({ name, description, whenToUse: str(input, "when_to_use"), loading, body, modelInvocable: input.disable_model_invocation !== true, userInvocable: input.user_invocable !== false }), {});
          register(skill);
          const versions = ctx.get("versions");
          if (versions !== undefined) {
            const author = typeof call.extras?.conversationId === "string" ? call.extras.conversationId : null;
            try {
              await versions.record("skill", skill.name, skillFolderSnapshot(folder, skill), { author, source: "tool" });
            } catch (error) {
              console.warn(`skill history could not record '${name}': ${reason(error)}`);
            }
          }
          return `created skill ${name} in ${folder}; it is listed now and is called with $${name} or /${name}`;
        },
      },
      ctx,
    );
  },
});
