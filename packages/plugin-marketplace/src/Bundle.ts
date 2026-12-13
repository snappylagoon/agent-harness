import { AgentScope, parseAgentYaml } from "@agent-harness/core";
import type { AgentParsed } from "@agent-harness/core";
import { CommandOrigin } from "@agent-harness/kernel";
import type { ICommandEntry } from "@agent-harness/kernel";
import { AGENT_FILE_SUFFIX } from "@agent-harness/plugin-agents";
import { CommandRefused, commandPaths, parseCommandFile } from "@agent-harness/plugin-commands";
import { readSkillFolder, skillFolders } from "@agent-harness/plugin-skills";
import type { AiSkill } from "@agent-harness/agent";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

/**
 * A plugin bundle (docs/MARKETPLACE.md): one folder that holds skills and commands, with a name and a version, in the layout of a Claude Code plugin.
 *
 *   <bundle>/.claude-plugin/plugin.json     (or .codex-plugin/plugin.json, as Codex writes it) { "name": "my-bundle", "version": "1.0.0", "description": "...", "skills": "skills", "commands": "commands" }
 *   <bundle>/skills/<skill>/SKILL.md        (default folder: `skills`)
 *   <bundle>/commands/<command>.md          (default folder: `commands`)
 *   <bundle>/agents/<agent>.agent.yaml      (default folder: `agents`; the manifest's `agents` may list folders or files inside the bundle; docs/AGENTS.md)
 *
 * What is loaded: skills as `bundle:skill` (and the command `/bundle:skill`), commands as `/bundle:command`, agents as `bundle:agent` (read with the `bundle` scope of the agent
 * definition: no approvals, nothing wider than the host, no command, path or secret; a file that breaks a rule is a warning that names the key). What is not: `hooks/`, Codex's `apps`,
 * and an agent file that is not a `.agent.yaml`: each is named in a warning, never silently dropped. MCP servers (`.mcp.json`, `mcpServers`) are read and handed to `mcp-servers`.
 */

/** Where a bundle's manifest may be: Claude Code's place first, then Codex's. */
export const BUNDLE_MANIFESTS = [join(".claude-plugin", "plugin.json"), join(".codex-plugin", "plugin.json")] as const;

/** The manifest of the bundle in `folder`, or null when it has none. */
export function manifestOf(folder: string): string | null {
  const found = BUNDLE_MANIFESTS.find((one) => existsSync(join(folder, one)));
  return found === undefined ? null : join(folder, found);
}

/** The name grammar of a bundle: lowercase words joined by hyphens (it prefixes every skill and command it ships). */
export const BUNDLE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A bundle that cannot be read: names the file. */
export class BundleRefused extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "BundleRefused";
  }
}

const paths = z.union([z.string(), z.array(z.string())]).optional();

const ManifestSchema = z.looseObject({
  name: z.string().regex(BUNDLE_NAME, "a lowercase name of words joined by hyphens"),
  version: z.string().min(1).optional(),
  description: z.string().optional(),
  skills: paths,
  commands: paths,
  agents: z.unknown().optional(),
  hooks: z.unknown().optional(),
  mcpServers: z.unknown().optional(),
});

export interface IBundleManifest {
  readonly name: string;
  readonly version: string | null;
  readonly description: string;
  /** Folders of the bundle that hold skill folders and command files. */
  readonly skills: readonly string[];
  readonly commands: readonly string[];
  /** Folders and `*.agent.yaml` files of the bundle that hold its agents. */
  readonly agents: readonly string[];
}

/** What reading a bundle left out or did not act on, named. */
export interface IBundleWarning {
  readonly path: string;
  readonly message: string;
}

/** A folder named by a manifest must stay inside the bundle. */
function insideOf(folder: string, given: string, manifest: string): string {
  const target = resolve(folder, given);
  const out = relative(resolve(folder), target);
  if (isAbsolute(given) || out === ".." || out.startsWith(`..${sep}`) || out === "") {
    throw new BundleRefused(manifest, `"${given}" is not a folder inside the bundle`);
  }
  return target;
}

/** The manifest of the bundle in `folder`. Throws `BundleRefused`. */
export function readManifest(folder: string): IBundleManifest {
  const path = manifestOf(folder);
  if (path === null) {
    throw new BundleRefused(join(folder, BUNDLE_MANIFESTS[0]), "there is no .claude-plugin/plugin.json or .codex-plugin/plugin.json: this folder is not a bundle");
  }
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new BundleRefused(path, `not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const made = ManifestSchema.safeParse(json);
  if (!made.success) {
    throw new BundleRefused(path, made.error.issues.map((issue) => `${issue.path.join(".") || "manifest"}: ${issue.message}`).join("; "));
  }
  const list = (given: unknown, fallback: string): string[] => {
    const names = typeof given === "string" ? [given] : Array.isArray(given) && given.every((one) => typeof one === "string") ? (given as string[]) : given === undefined ? (existsSync(join(folder, fallback)) ? [fallback] : []) : [];
    return names.map((one) => insideOf(folder, one, path));
  };
  return {
    name: made.data.name,
    version: made.data.version ?? null,
    description: made.data.description ?? "",
    skills: list(made.data.skills, "skills"),
    commands: list(made.data.commands, "commands"),
    agents: list(made.data.agents, "agents"),
  };
}

/** An agent file of a bundle that read. */
export interface IBundleAgent {
  /** The registry id: `<bundle>:<slug>`. */
  readonly id: string;
  readonly path: string;
  readonly parsed: AgentParsed;
}

/** The agent files named by `targets` (a folder: its `*.agent.yaml` files; or a file), those that read under the `bundle` scope, and a warning for each that did not. */
function agentsOf(bundle: string, targets: readonly string[], warnings: IBundleWarning[]): IBundleAgent[] {
  const files: string[] = [];
  const notAgent = (path: string): void => {
    warnings.push({ path, message: `${path}: not loaded: an agent here is a ${AGENT_FILE_SUFFIX} file (docs/AGENTS.md)` });
  };
  for (const target of targets) {
    if (!existsSync(target)) {
      warnings.push({ path: target, message: `${target}: the agents path is not in the bundle` });
    } else if (statSync(target).isDirectory()) {
      for (const name of readdirSync(target).sort()) {
        if (name.endsWith(AGENT_FILE_SUFFIX)) {
          files.push(join(target, name));
        } else if (statSync(join(target, name)).isFile()) {
          notAgent(join(target, name));
        }
      }
    } else if (target.endsWith(AGENT_FILE_SUFFIX)) {
      files.push(target);
    } else {
      notAgent(target);
    }
  }
  const found: IBundleAgent[] = [];
  for (const path of [...new Set(files)]) {
    const parsed = parseAgentYaml(readFileSync(path, "utf8"), AgentScope.Bundle);
    if (!parsed.ok) {
      warnings.push({ path, message: `${path}: agent not loaded: ${parsed.errors.map((one) => (one.path === "" ? one.message : `${one.path}: ${one.message}`)).join("; ")}` });
      continue;
    }
    const id = `${bundle}:${parsed.definition.agent}`;
    const first = found.find((one) => one.id === id);
    if (first !== undefined) {
      warnings.push({ path, message: `${path}: agent not loaded: ${id} is already defined by ${first.path}` });
      continue;
    }
    found.push({ id, path, parsed });
  }
  return found;
}

/** A bundle read: its manifest, the skills (under their own names) and commands (named `bundle:name`), and what was left out. */
export interface IBundle {
  readonly folder: string;
  readonly manifest: IBundleManifest;
  readonly skills: readonly AiSkill[];
  readonly commands: readonly { readonly name: string; readonly entry: ICommandEntry }[];
  /** The agents it ships that read under the `bundle` scope, by registry id `<bundle>:<slug>`. */
  readonly agents: readonly IBundleAgent[];
  /** The MCP servers it ships, by their own names, as written (`.mcp.json`, `mcpServers` of the manifest: inline or the path of a file inside the bundle). */
  readonly mcpServers: Readonly<Record<string, unknown>>;
  readonly warnings: readonly IBundleWarning[];
}

/** The servers of one `mcpServers` value or `.mcp.json` file: `{ mcpServers: {...} }` or the map itself. */
function serversIn(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const inner = (value as Record<string, unknown>)["mcpServers"];
  const map = typeof inner === "object" && inner !== null && !Array.isArray(inner) ? inner : value;
  return map as Record<string, unknown>;
}

function mcpServersOf(folder: string, manifestPath: string, raw: Record<string, unknown>, warnings: IBundleWarning[]): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  const sources: [string, unknown][] = [];
  const declared = raw["mcpServers"];
  if (typeof declared === "string") {
    try {
      sources.push([declared, JSON.parse(readFileSync(insideOf(folder, declared, manifestPath), "utf8"))]);
    } catch (error) {
      warnings.push({ path: manifestPath, message: `${manifestPath}: mcpServers "${declared}" could not be read: ${error instanceof Error ? error.message : String(error)}` });
    }
  } else if (declared !== undefined) {
    sources.push(["mcpServers", declared]);
  }
  const own = join(folder, ".mcp.json");
  if (existsSync(own)) {
    try {
      sources.push([".mcp.json", JSON.parse(readFileSync(own, "utf8"))]);
    } catch (error) {
      warnings.push({ path: own, message: `${own}: not valid JSON: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  for (const [where, value] of sources) {
    const map = serversIn(value);
    if (map === null) {
      warnings.push({ path: manifestPath, message: `${manifestPath}: ${where} is not a map of servers` });
      continue;
    }
    Object.assign(found, map);
  }
  return found;
}

/** Read the bundle in `folder`. A skill or command file that does not load is a warning; a manifest that does not is `BundleRefused`. */
export function readBundle(folder: string): IBundle {
  const manifest = readManifest(folder);
  const warnings: IBundleWarning[] = [];
  const manifestPath = manifestOf(folder) ?? join(folder, BUNDLE_MANIFESTS[0]);
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  if (raw["agents"] !== undefined && typeof raw["agents"] !== "string" && !(Array.isArray(raw["agents"]) && raw["agents"].every((one) => typeof one === "string"))) {
    warnings.push({ path: manifestPath, message: `${manifestPath}: "agents" is not loaded: it is a path or a list of paths inside the bundle (docs/MARKETPLACE.md)` });
  }
  for (const key of ["hooks", "apps"]) {
    if (raw[key] !== undefined) {
      warnings.push({ path: manifestPath, message: `${manifestPath}: "${key}" is not loaded: a bundle here ships skills and commands (docs/MARKETPLACE.md)` });
    }
  }
  for (const own of ["hooks", ".app.json"]) {
    if (existsSync(join(folder, own))) {
      warnings.push({ path: join(folder, own), message: `${join(folder, own)}: not loaded: a bundle here ships skills and commands (docs/MARKETPLACE.md)` });
    }
  }
  const skills: AiSkill[] = [];
  for (const directory of manifest.skills) {
    if (!existsSync(directory) || !statSync(directory).isDirectory()) {
      continue;
    }
    for (const skillFolder of skillFolders(directory)) {
      try {
        const read = readSkillFolder(skillFolder);
        skills.push(read.skill);
        warnings.push(...read.warnings);
      } catch (error) {
        warnings.push({ path: skillFolder, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  const commands: { name: string; entry: ICommandEntry }[] = [];
  for (const directory of manifest.commands) {
    for (const found of commandPaths(directory)) {
      // `_conventions.md` is a document the other files point to (Codex plugins write them), not a command
      if (found.base.startsWith("_")) {
        continue;
      }
      try {
        const file = parseCommandFile(readFileSync(found.path, "utf8"), found.path, found.namespace, found.base, CommandOrigin.Plugin);
        commands.push({ name: `${manifest.name}:${file.name}`, entry: file.entry });
      } catch (error) {
        warnings.push({ path: found.path, message: error instanceof CommandRefused ? error.message : `${found.path}: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
  }
  return { folder, manifest, skills, commands, agents: agentsOf(manifest.name, manifest.agents, warnings), mcpServers: mcpServersOf(folder, manifestPath, raw, warnings), warnings };
}

/** What a person is told before a bundle is installed: what it ships, and what could run. */
export interface IBundleContents {
  readonly name: string;
  readonly version: string | null;
  readonly skills: number;
  readonly commands: number;
  /** Files that are code (scripts, binaries) or sit in `scripts/` or `bin/`: what a skill could be told to run. */
  readonly scripts: readonly string[];
  readonly hooks: boolean;
  readonly mcp: boolean;
  /** Codex "apps" (connectors): not loaded here. */
  readonly apps: boolean;
  /** The agents it ships (`*.agent.yaml`), each with what it needs, so the trust step can list them. */
  readonly agents: readonly IBundleAgentSummary[];
}

/** An agent of a bundle as the trust review lists it. */
export interface IBundleAgentSummary {
  readonly name: string;
  readonly description: string;
  readonly skills: readonly string[];
  readonly mcp: readonly string[];
  /** The start of its instructions: model-facing text a person reads before it is enabled. */
  readonly instructions: string;
}

const INSTRUCTIONS_SHOWN = 400;

const DATA_EXTENSIONS = new Set([".md", ".json", ".txt", ".yaml", ".yml", ".csv", ".png", ".svg", ".jpg", ".jpeg", ".gif"]);
const SCRIPT_LIMIT = 50;

function filesUnder(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name === ".git" || entry.name === "node_modules" || lstatSync(path).isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(path);
      } else {
        found.push(relative(root, path).split(sep).join("/"));
      }
    }
  };
  walk(root);
  return found.sort();
}

export function bundleContents(folder: string): IBundleContents {
  const manifest = readManifest(folder);
  const read = readBundle(folder);
  const scripts = filesUnder(folder).filter((file) => {
    const dot = file.lastIndexOf(".");
    const extension = dot === -1 ? "" : file.slice(dot).toLowerCase();
    return !file.startsWith(".claude-plugin/") && !file.startsWith(".codex-plugin/") && (!DATA_EXTENSIONS.has(extension) || /(^|\/)(scripts|bin)\//.test(file));
  });
  const raw = JSON.parse(readFileSync(manifestOf(folder) ?? "", "utf8")) as Record<string, unknown>;
  return {
    name: manifest.name,
    version: manifest.version,
    skills: read.skills.length,
    commands: read.commands.length,
    scripts: scripts.slice(0, SCRIPT_LIMIT),
    hooks: raw["hooks"] !== undefined || existsSync(join(folder, "hooks")),
    mcp: raw["mcpServers"] !== undefined || existsSync(join(folder, ".mcp.json")),
    apps: raw["apps"] !== undefined || existsSync(join(folder, ".app.json")),
    agents: read.agents.map((one) => {
      const definition = one.parsed.definition;
      return {
        name: definition.agent,
        description: definition.description,
        skills: (definition.skills ?? []).map((skill) => (typeof skill === "string" ? skill : skill.name)),
        mcp: [...(definition.mcp ?? [])],
        instructions: (definition.instructions ?? "").slice(0, INSTRUCTIONS_SHOWN),
      };
    }),
  };
}

/** The bundle folders directly inside `directory` (those with a manifest), or `directory` itself when it is one. */
export function bundleFolders(directory: string): string[] {
  const root = resolve(directory);
  if (manifestOf(root) !== null) {
    return [root];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && manifestOf(join(root, entry.name)) !== null)
    .map((entry) => join(root, entry.name))
    .sort();
}
