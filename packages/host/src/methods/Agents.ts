import { AgentErrorCode, AgentScope, AiErrorCode, InspectErrorCode, agentToYaml, checkAgent, parseAgentYaml } from "@agent-harness/core";
import type { AgentDefinition, AgentFileError, AgentParsed, VersionSource } from "@agent-harness/core";
import type { IAgentEntry, IVersionApplier } from "@agent-harness/kernel";
import type { AgentsFiles } from "@agent-harness/plugin-agents/Directory";
import { exportAgent, exportSkill } from "@agent-harness/plugin-agents/Export";
import type { IInlineSkillSource, SkillExportFormat } from "@agent-harness/plugin-agents/Export";
import { AGENT_FILE_SUFFIX, agentKeyOf, agentKeyOfEntry, agentSnapshot } from "@agent-harness/plugin-agents/Resolve";
import { AgentWriteError, AgentWriteFailure, writeAgent } from "@agent-harness/plugin-agents/Write";
import type { IAgentWriteOptions, IAgentWritten } from "@agent-harness/plugin-agents/Write";
import { McpStatus } from "@agent-harness/plugin-mcp";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";
import { scrubbedContentHash } from "@agent-harness/sessions/services";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { IHost } from "../Host";
import { versionsOf } from "./Versions";
import type { VersionRecorded } from "./Versions";

/**
 * The host's agent methods (docs/AGENTS.md): the catalogue the `agents-directory` plugin fills, with, for each agent, what it requires and what this host
 * does not have now; and the writing of user and project agents (`agents.save`, `agents.delete`, `agents.import`, `agents.export`). The file's own path never
 * leaves the engine.
 */

export type AgentRequiresListed = {
  readonly skills: readonly { readonly name: string; readonly hash: string | null }[];
  readonly mcp: readonly string[];
  readonly tools: readonly string[];
};

/** What an agent names that this host lacks: skills not in `skills`, MCP servers not connected, tools not in `tools`. */
export type AgentMissing = { readonly skills: readonly string[]; readonly mcp: readonly string[]; readonly tools: readonly string[] };

export type AgentListed = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly origin: string;
  readonly canEdit: boolean;
  readonly revision: string;
  /** The revision number of the agent in this host's history; null for a shipped or bundle agent and for one never recorded. */
  readonly version: number | null;
  readonly model: string | null;
  readonly requires: AgentRequiresListed;
  readonly missing: AgentMissing;
};

export type AgentDetailed = AgentListed & {
  /** The normalised definition, keys as the file spells them. */
  readonly definition: Readonly<Record<string, unknown>>;
  readonly yaml: string;
};

/** The skills, servers and tools of `requires` this host does not have. A server counts as present only while it is connected: that is what a binding needs. */
export function missingOf(host: IHost, requires: IAgentEntry["requires"]): AgentMissing {
  const { root } = host.kernel;
  const connected = new Set((root.get("mcp")?.servers.list() ?? []).filter((server) => server.status === McpStatus.Connected).map((server) => server.id));
  return {
    skills: requires.skills.map((skill) => skill.name).filter((name) => !root.skills.has(name)),
    mcp: requires.mcp.filter((name) => !connected.has(name)),
    tools: requires.tools.filter((name) => !root.tools.has(name)),
  };
}

type EntryLike = Pick<IAgentEntry, "definition" | "origin" | "canEdit" | "revision" | "requires">;

/** The version of an agent as this process knows it: null for one that has no history key (shipped, bundle) or was never recorded. */
function versionOfEntry(host: IHost, entry: Pick<IAgentEntry, "origin" | "definition">): number | null {
  const key = agentKeyOfEntry(entry);
  return key === null ? null : (versionsOf(host)?.latestOf("agent", key) ?? null);
}

function listedOf(host: IHost, id: string, entry: EntryLike, version?: number | null): AgentListed {
  const definition = entry.definition as AgentDefinition;
  return {
    id,
    name: definition.agent,
    description: definition.description,
    origin: entry.origin,
    canEdit: entry.canEdit,
    revision: entry.revision,
    version: version === undefined ? versionOfEntry(host, entry) : version,
    model: definition.model ?? null,
    requires: { skills: entry.requires.skills.map((skill) => ({ name: skill.name, hash: skill.hash ?? null })), mcp: entry.requires.mcp, tools: entry.requires.tools },
    missing: missingOf(host, entry.requires),
  };
}

const detailOf = (host: IHost, id: string, entry: EntryLike, version?: number | null): AgentDetailed => ({ ...listedOf(host, id, entry, version), definition: entry.definition, yaml: agentToYaml(entry.definition as AgentDefinition) });

const notFound = (id: string): SessionNotFound => new SessionNotFound(InspectErrorCode.AgentNotFound, `no agent named '${id}'`);

/** `agents.list`: every agent of the catalogue, by id. */
export function listAgents(host: IHost): { readonly items: readonly AgentListed[] } {
  return { items: host.kernel.root.agents.list().map(({ id, entry }) => listedOf(host, id, entry)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

/** `agents.get`: one agent in full; `agent_not_found` when the catalogue has none by that id. */
export function getAgent(host: IHost, id: string): AgentDetailed {
  const entry = host.kernel.root.agents.get(id);
  if (entry === undefined) {
    throw notFound(id);
  }
  return detailOf(host, id, entry);
}

// --- writing: agents.save, agents.delete, agents.import, agents.export ---

export type AgentSourceInput = { readonly yaml?: string; readonly definition?: Readonly<Record<string, unknown>> };
export type AgentCaller = { readonly id: string };
export type SaveAgentInput = AgentSourceInput & {
  readonly agentId?: string;
  readonly scope?: "user" | "project";
  /** The `revision` the caller read: when the file now has another, the save is `version_conflict`. Left out, the last write wins. */
  readonly expectedRevision?: string;
  /** Free text kept with the new version. */
  readonly note?: string;
  /** Who saves: the author of the version. */
  readonly caller?: AgentCaller;
  /** Where the save comes from (default `api`; an import says `import`). */
  readonly source?: VersionSource;
};
export type SaveAgentOutput = {
  readonly agent: AgentDetailed;
  /** The version this save recorded or found current; null when no history is kept or the content was too large. */
  readonly version: number | null;
  readonly history?: "skipped_too_large";
};
export type ImportAgentInput = AgentSourceInput & { readonly save?: boolean; readonly scope?: "user" | "project"; readonly caller?: AgentCaller };
export type ImportAgentOutput = {
  readonly valid: boolean;
  readonly errors: readonly AgentFileError[];
  readonly preview: (Pick<AgentListed, "name" | "description" | "revision" | "model" | "requires" | "missing"> & { readonly definition: Readonly<Record<string, unknown>>; readonly yaml: string }) | null;
  readonly exists: boolean;
  readonly saved: AgentDetailed | null;
};
export type ExportAgentOutput = { readonly yaml: string; readonly fileName: string; readonly inlined: readonly string[]; readonly omitted: readonly { readonly name: string; readonly reason: string }[] };

const filesOf = (host: IHost): AgentsFiles | undefined => host.kernel.root.get("agentsFiles" as never) as AgentsFiles | undefined;

const scopeOf = (scope: "user" | "project" | undefined): AgentScope => (scope === "project" ? AgentScope.Project : AgentScope.User);

type Source = { readonly ok: true; readonly parsed: AgentParsed } | { readonly ok: false; readonly errors: readonly AgentFileError[] };

/** The definition a caller gave, as text or as an object (exactly one), checked with the rules of `scope`. A file that does not read is `ok: false`, never thrown. */
function readSource(input: AgentSourceInput, scope: AgentScope): Source {
  if ((input.yaml === undefined) === (input.definition === undefined)) {
    throw new SessionRefused("invalid_input", "give the agent as `yaml` or as `definition`, one of the two");
  }
  const result = input.yaml === undefined ? checkAgent(input.definition, scope) : parseAgentYaml(input.yaml, scope);
  return result.ok ? { ok: true, parsed: result } : { ok: false, errors: result.errors };
}

const describe = (errors: readonly AgentFileError[]): string => errors.map((error) => (error.path === "" ? error.message : `${error.path}: ${error.message}`)).join("; ");

/** `writeAgent` with its refusals as the host's errors: a slug that is taken is `agent_exists`, a definition that does not read is `agent_invalid`. */
function writeAgentOrThrow(directory: string, definition: unknown, options: IAgentWriteOptions): IAgentWritten {
  try {
    return writeAgent(directory, definition, options);
  } catch (error) {
    if (error instanceof AgentWriteError) {
      throw error.failure === AgentWriteFailure.Exists ? new SessionConflict(AgentErrorCode.Exists, error.message) : new SessionRefused(AgentErrorCode.Invalid, error.message, { errors: error.errors });
    }
    throw error;
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The revision the file holds now, or null when it is gone or does not read. */
function liveRevisionOf(path: string, scope: AgentScope): string | null {
  try {
    const parsed = parseAgentYaml(readFileSync(path, "utf8"), scope);
    return parsed.ok ? parsed.revision : null;
  } catch {
    return null;
  }
}

/** The snapshot of the file as it is now, or null when it is gone or does not read. */
function liveSnapshotOf(path: string, scope: AgentScope): Record<string, unknown> | null {
  try {
    const parsed = parseAgentYaml(readFileSync(path, "utf8"), scope);
    return parsed.ok ? agentSnapshot(parsed.definition, scope, path) : null;
  } catch {
    return null;
  }
}

/**
 * `agents.save`: write the definition as `<slug>.agent.yaml` (`writeAgent`). With `agentId` the agent is updated in the folder it came from (a changed slug
 * renames the file); only a user or project agent can be (`agent_read_only`). Without it a new one is made in the user's folder (or the project's), and a name
 * that is taken is `agent_exists`. A definition that does not read is `agent_invalid` with each key in `detail.errors`. With `expectedRevision` a file that
 * changed since the caller read it is `version_conflict`.
 *
 * The write is recorded in the history after it succeeded (best effort: a store that fails or content over the cap leaves `version` null, the save stands).
 * A slug rename writes a tombstone under the old key and version 1 under the new key (`renamed_from`).
 */
export async function saveAgent(host: IHost, input: SaveAgentInput): Promise<SaveAgentOutput> {
  const files = filesOf(host);
  let scope = scopeOf(input.scope);
  let directory: string | null | undefined;
  let replacing: IAgentEntry | undefined;
  if (input.agentId !== undefined) {
    const entry = host.kernel.root.agents.get(input.agentId);
    if (entry === undefined) {
      throw notFound(input.agentId);
    }
    if (!entry.canEdit) {
      throw new SessionForbidden(AgentErrorCode.ReadOnly, `'${input.agentId}' is a ${entry.origin} agent and cannot be edited: duplicate it to edit`);
    }
    scope = entry.origin === AgentScope.Project ? AgentScope.Project : AgentScope.User;
    directory = dirname(entry.path);
    replacing = entry;
  } else {
    directory = scope === AgentScope.Project ? files?.projects[0] : files?.user;
  }
  if (directory === undefined || directory === null) {
    throw new SessionRefused(AgentErrorCode.NotConfigured, scope === AgentScope.Project ? "this host has no project folder for agents" : "this host keeps no folder for the user's agents");
  }
  const source = readSource(input, scope);
  if (!source.ok) {
    throw new SessionRefused(AgentErrorCode.Invalid, `the agent is not valid: ${describe(source.errors)}`, { errors: source.errors });
  }
  if (input.expectedRevision !== undefined && replacing !== undefined && liveRevisionOf(replacing.path, scope) !== input.expectedRevision) {
    throw new SessionConflict(AiErrorCode.VersionConflict, `'${input.agentId}' changed since it was read (revision ${input.expectedRevision}): read it again`);
  }
  const { definition, revision, requires } = source.parsed;
  const oldDefinition = replacing?.definition as AgentDefinition | undefined;
  const renamedFrom = oldDefinition !== undefined && oldDefinition.agent !== definition.agent ? agentKeyOf(scope, oldDefinition.agent) : null;
  // the old content, taken before the old file goes (a rename keeps it restorable under the old key)
  const oldSnapshot = renamedFrom !== null && replacing !== undefined && oldDefinition !== undefined ? agentSnapshot(oldDefinition, scope, replacing.path) : null;
  const written = writeAgentOrThrow(directory, definition, { scope, ...(replacing === undefined ? {} : { replacing: replacing.path }) });
  const key = agentKeyOf(scope, definition.agent);
  const author = input.caller?.id ?? null;
  const recorder = versionsOf(host);
  let recorded: VersionRecorded = { version: null, changed: false };
  if (recorder?.enabled === true) {
    try {
      if (renamedFrom !== null && oldSnapshot !== null) {
        await recorder.recordFull("agent", renamedFrom, oldSnapshot, { author: null, source: "system" });
        await recorder.recordFull("agent", renamedFrom, null, { author, source: input.source ?? "api" });
      }
      recorded = await recorder.recordFull("agent", key, agentSnapshot(definition, scope, written.path), {
        author,
        source: input.source ?? "api",
        ...(input.note === undefined ? {} : { note: input.note }),
        parentVersion: renamedFrom === null ? recorder.latestOf("agent", key) : null,
        renamedFrom,
      });
    } catch (error) {
      console.warn(`agent history could not record '${key}': ${reasonOf(error)}`);
    }
  }
  files?.refresh();
  return {
    agent: detailOf(host, definition.agent, { definition, revision, origin: scope, canEdit: true, requires }, recorded.version),
    version: recorded.version,
    ...(recorded.history === undefined ? {} : { history: recorded.history }),
  };
}

/**
 * `agents.delete`: remove the file of a user or project agent. The history records first: the current content (when it is not recorded yet) and then a
 * tombstone, so the agent can be restored. A store that is kept and fails refuses the delete (`version_record_failed`) and the file stays; a host with no
 * store deletes and answers `version` null.
 */
export async function deleteAgent(host: IHost, id: string, caller?: AgentCaller): Promise<{ readonly version: number | null }> {
  const entry = host.kernel.root.agents.get(id);
  if (entry === undefined) {
    throw notFound(id);
  }
  if (!entry.canEdit) {
    throw new SessionForbidden(AgentErrorCode.ReadOnly, `'${id}' is a ${entry.origin} agent and cannot be removed`);
  }
  const key = agentKeyOfEntry(entry);
  const recorder = versionsOf(host);
  let version: number | null = null;
  if (key !== null && recorder?.enabled === true) {
    try {
      await recorder.recordFull("agent", key, agentSnapshot(entry.definition as AgentDefinition, entry.origin as AgentScope, entry.path), { author: null, source: "system" });
      version = (await recorder.recordFull("agent", key, null, { author: caller?.id ?? null, source: "api" })).version;
    } catch (error) {
      throw new SessionRefused(AiErrorCode.VersionRecordFailed, `the history could not record the delete of '${id}', so nothing was deleted: ${reasonOf(error)}`);
    }
  }
  rmSync(entry.path, { force: true });
  filesOf(host)?.refresh();
  return { version };
}

/** `agents.import`: check the text, say what it requires and what is missing here, and write it only when `save` is true. It creates no MCP server and runs nothing. */
export async function importAgent(host: IHost, input: ImportAgentInput): Promise<ImportAgentOutput> {
  const scope = scopeOf(input.scope);
  const source = readSource(input, scope);
  if (!source.ok) {
    return { valid: false, errors: source.errors, preview: null, exists: false, saved: null };
  }
  const { definition, revision, requires } = source.parsed;
  const listed = listedOf(host, definition.agent, { definition, revision, origin: scope, canEdit: true, requires });
  const exists = host.kernel.root.agents.has(definition.agent);
  const saved = input.save === true ? (await saveAgent(host, { ...input, save: undefined, source: "import" } as SaveAgentInput)).agent : null;
  return {
    valid: true,
    errors: [],
    preview: { name: listed.name, description: listed.description, revision, model: listed.model, requires: listed.requires, missing: listed.missing, definition, yaml: agentToYaml(definition) },
    exists,
    saved,
  };
}

/**
 * The agents applier of the history (kind `agent`, key `<scope>:<slug>`): a restore re-applies the recorded definition through `writeAgent`, so the checks of a
 * save run again (`agent_invalid`, `agent_exists`, `agent_read_only`). It refuses when the file on disk is not what the latest version recorded
 * (`version_conflict`), and restoring a tombstone removes the file. A deleted agent is recreated; the instructions file named by the definition is written back.
 */
export function agentsApplier(host: IHost): IVersionApplier {
  return {
    tombstones: true,
    async apply(key, content, context): Promise<void> {
      const at = key.indexOf(":");
      const scope = key.slice(0, at);
      const slug = key.slice(at + 1);
      if ((scope !== AgentScope.User && scope !== AgentScope.Project) || slug === "") {
        throw new SessionRefused(AiErrorCode.VersionKindUnsupported, `'${key}' is not the key of an agent`);
      }
      const files = filesOf(host);
      const directory = scope === AgentScope.Project ? files?.projects[0] : files?.user;
      if (directory === undefined || directory === null) {
        throw new SessionRefused(AgentErrorCode.NotConfigured, scope === AgentScope.Project ? "this host has no project folder for agents" : "this host keeps no folder for the user's agents");
      }
      const entry = host.kernel.root.agents.get(slug);
      if (entry !== undefined && !entry.canEdit) {
        throw new SessionForbidden(AgentErrorCode.ReadOnly, `'${slug}' is a ${entry.origin} agent and cannot be edited: duplicate it to edit`);
      }
      const candidate = join(directory, `${slug}${AGENT_FILE_SUFFIX}`);
      const live = entry !== undefined && entry.origin === scope ? entry.path : existsSync(candidate) ? candidate : undefined;
      if (live !== undefined) {
        if (context.latestHash === scrubbedContentHash(null)) {
          throw new SessionConflict(AgentErrorCode.Exists, `an agent named '${slug}' already exists: it was recreated after it was deleted`);
        }
        const now = liveSnapshotOf(live, scope);
        if (now === null || (context.latestHash !== null && scrubbedContentHash(now) !== context.latestHash)) {
          throw new SessionConflict(AiErrorCode.VersionConflict, `'${slug}' changed on disk since its latest version: save or reload it first`);
        }
      }
      if (content === null) {
        if (live !== undefined) {
          rmSync(live, { force: true });
        }
        files?.refresh();
        return;
      }
      const definition = content["definition"] as AgentDefinition;
      writeAgentOrThrow(directory, definition, { scope, ...(live === undefined ? {} : { replacing: live }) });
      const text = content["instructionsFileText"];
      if (typeof definition.instructionsFile === "string" && typeof text === "string") {
        const target = join(directory, definition.instructionsFile);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text, "utf8");
      }
      files?.refresh();
    },
  };
}

/** What a skill of the host gives to be shared: its text, the text files it attaches and, when it has a folder, its `SKILL.md` as written. Undefined when the host has no such skill. */
function skillSourceOf(host: IHost, name: string): IInlineSkillSource | undefined {
  const found = (host.kernel.root.skills.get(name) as { skill?: { description: string; template: string; files: Readonly<Record<string, string>>; directory?: string } } | undefined)?.skill;
  if (found === undefined) {
    return undefined;
  }
  const file = found.directory === undefined ? null : join(found.directory, "SKILL.md");
  return { description: found.description, body: found.template, files: found.files, ...(file !== null && existsSync(file) ? { markdown: readFileSync(file, "utf8") } : {}) };
}

export type ExportSkillOutput = { readonly fileName: string; readonly format: SkillExportFormat; readonly text: string | null; readonly data: string | null };

/** `skills.export`: a skill of this host to share, as a zip of its folder (`data`, base64) or in the inline form of an agent file (`text`). */
export function exportSkillOf(host: IHost, name: string, format: SkillExportFormat): ExportSkillOutput {
  const source = skillSourceOf(host, name);
  if (source === undefined) {
    throw new SessionNotFound(InspectErrorCode.SkillNotFound, `no skill named '${name}' is mounted`);
  }
  let out: ReturnType<typeof exportSkill>;
  try {
    out = exportSkill(name, source, format);
  } catch (error) {
    throw new SessionRefused(AgentErrorCode.Invalid, error instanceof Error ? error.message : String(error));
  }
  return { fileName: out.fileName, format: out.format, text: out.text, data: out.data === null ? null : Buffer.from(out.data).toString("base64") };
}

/** `agents.export`: the YAML text of an agent; with `includeSkills` the skills it names by reference that this host has are inlined, within the caps. */
export function exportAgentOf(host: IHost, id: string, includeSkills: boolean): ExportAgentOutput {
  const entry = host.kernel.root.agents.get(id);
  if (entry === undefined) {
    throw notFound(id);
  }
  const definition = entry.definition as AgentDefinition;
  const skill = (name: string): IInlineSkillSource | undefined => skillSourceOf(host, name);
  const out = exportAgent(definition, { includeSkills, skill });
  return { yaml: out.yaml, fileName: `${definition.agent}.agent.yaml`, inlined: out.inlined, omitted: out.omitted };
}
