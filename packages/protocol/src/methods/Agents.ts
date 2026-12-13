import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";
import { OpenMap } from "../wire/Primitives";
import { HistoryNote } from "../wire/Views";
import { verbatim } from "../wire/Verbatim";

const str = z.string();

/** What an agent names that the host must have (computed from the file, never written in it). */
const AgentRequires = z.object({
  skills: z.array(z.object({ name: str, hash: str.nullable().meta({ description: "The hash the skill had when the agent was shared, when pinned" }) })),
  mcp: z.array(str).meta({ description: "Names of MCP servers" }),
  tools: z.array(str).meta({ description: "Names of tools in `tools.enabled`" }),
});

/** Of what an agent requires, what this host does not have now. */
const AgentMissing = z.object({
  skills: z.array(str).meta({ description: "Skills not in the `skills` registry" }),
  mcp: z.array(str).meta({ description: "MCP servers that are not connected" }),
  tools: z.array(str).meta({ description: "Tools not in the `tools` registry" }),
});

/** One agent of the catalogue (docs/AGENTS.md): what a picker or a list shows. */
export const AgentView = z.object({
  id: str.meta({ description: "The catalogue id: the slug, or `<bundle>:<slug>` for a bundle's agent" }),
  name: str.meta({ description: "The slug the file declares (`agent:`)" }),
  description: str.meta({ description: "The routing text shown in pickers" }),
  origin: str.meta({ description: "`shipped`, `user`, `project` or `bundle:<name>`" }),
  can_edit: z.boolean().meta({ description: "Only a `user` or `project` agent can be edited or removed; the others are duplicated to edit" }),
  revision: str.meta({ description: "The sha256 of the normalised definition, 12 characters; it changes only when the content does" }),
  version: z.number().int().nullable().meta({ description: "The revision number of the agent in this host's history (`versions.list`); null for a shipped or bundle agent and for one never recorded" }),
  model: str.nullable().meta({ description: "The model address the agent asks for; null: the session's own" }),
  requires: AgentRequires,
  missing: AgentMissing,
});

const AgentDetail = AgentView.extend({
  definition: verbatim(OpenMap, "E4: the normalised definition, keys as the file spells them (camelCase: instructionsFile, maxSteps), nothing renamed"),
  yaml: str.meta({ description: "The definition as the text of its `.agent.yaml`" }),
});

/** What a definition said when it was read, before it is a file of the catalogue: what a person is shown while importing or editing. */
const AgentPreview = z.object({
  name: str.meta({ description: "The slug the definition declares (`agent:`)" }),
  description: str,
  revision: str.meta({ description: "The sha256 of the normalised definition, 12 characters" }),
  model: str.nullable(),
  requires: AgentRequires,
  missing: AgentMissing,
  definition: verbatim(OpenMap, "E4: the normalised definition, keys as the file spells them (camelCase: instructionsFile, maxSteps), nothing renamed"),
  yaml: str.meta({ description: "The definition as the text of its `.agent.yaml`" }),
});

/** Where a new agent is written: the user's folder, or the first project's `.agent-harness/agents`. */
const AgentWriteScope = z.enum(["user", "project"]).default("user").meta({ description: "`user`: the user's folder (default). `project`: the `.agent-harness/agents` folder of the host's project" });

/** The definition to write, as text or as an object: exactly one of the two. */
const AgentSource = {
  yaml: str.optional().meta({ description: "The text of an `.agent.yaml`. Give this or `definition`" }),
  definition: verbatim(OpenMap, "E4: a definition as an object, keys spelled as the file spells them (camelCase)").optional(),
};

export const agents = methodsOf([
  defineMethod({
    method: "agents.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/agents`, status: 200 },
    summary: "The agents of the catalogue (shipped, user, project, bundle) with their origin, revision, whether they can be edited, what each requires and what is missing on this host",
    params: z.strictObject({}),
    result: page(AgentView),
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "agents.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/agents/{agent_id}`, status: 200 },
    summary: "One agent in full: its definition and its YAML, with what it requires and what is missing here",
    params: z.strictObject({ agent_id: str.min(1).meta({ description: "The catalogue id, as `agents.list` gives it (`bundle:slug` for a bundle's agent)" }) }),
    result: z.object({ agent: AgentDetail }),
    errors: ["agent_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "agents.save",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/agents`, status: 200 },
    summary: "Write a user or project agent: a new one (a name that is taken is refused), or, with `agent_id`, an update of one that can be edited (a changed name renames the file). The definition is checked with the loader's own rules; the engine's catalogue shows it at once",
    params: z.strictObject({
      ...AgentSource,
      agent_id: str.min(1).optional().meta({ description: "The catalogue id of the agent being updated. Left out, a new agent is made" }),
      scope: AgentWriteScope,
      expected_revision: str.optional().meta({ description: "The `revision` the caller read: when the file now has another, the save is `version_conflict`. Left out, the last write wins" }),
      note: str.max(500).optional().meta({ description: "Free text kept with the new version of the history" }),
    }),
    result: z.object({
      agent: AgentDetail,
      version: z.number().int().nullable().meta({ description: "The version this save recorded or found current; null when no history is kept" }),
      history: HistoryNote.optional().meta({ description: "`skipped_too_large`: the save worked but the version was not recorded" }),
    }),
    errors: ["agent_invalid", "agent_exists", "agent_read_only", "agent_not_found", "agents_not_configured", "invalid_input", "version_conflict"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "agents.delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/agents/{agent_id}`, status: 200 },
    summary: "Remove the file of a user or project agent. A shipped or bundle agent is refused. Sessions bound to it keep their snapshot",
    params: z.strictObject({ agent_id: str.min(1).meta({ description: "The catalogue id" }) }),
    result: z.object({ version: z.number().int().nullable().meta({ description: "The tombstone version that makes the agent restorable; null when no history is kept" }) }),
    errors: ["agent_not_found", "agent_read_only", "agents_not_configured", "version_record_failed"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "agents.import",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/agents/import`, status: 200 },
    summary: "Read an agent from YAML text: check it, say what it requires and what is missing on this host, and write it only when `save` is true. It never creates an MCP server and never runs anything; a file that does not read answers `valid: false` with each key that is wrong",
    params: z.strictObject({
      ...AgentSource,
      save: z.boolean().default(false).meta({ description: "Write the agent into the user's or project's folder when it is valid (a name already taken is refused)" }),
      scope: AgentWriteScope,
    }),
    result: z.object({
      valid: z.boolean(),
      errors: z.array(z.object({ path: str.meta({ description: "The key that is wrong (`limits.maxStep`), empty for the file as a whole" }), message: str })),
      preview: AgentPreview.nullable().meta({ description: "What the file says; null when it is not valid" }),
      exists: z.boolean().meta({ description: "An agent of this name is already in the catalogue" }),
      saved: AgentDetail.nullable().meta({ description: "The agent as written, when `save` was true and it was valid" }),
    }),
    errors: ["agent_exists", "agents_not_configured", "invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "agents.export",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/agents/{agent_id}/export`, status: 200 },
    summary: "The YAML text of an agent, to share. With `include_skills`, the skills it names by reference are written inline (within the skill caps); machine-specific secret references become placeholder names, and no command, address or path is ever in the file",
    params: z.strictObject({
      agent_id: str.min(1).meta({ description: "The catalogue id" }),
      include_skills: z.boolean().default(false).meta({ description: "Inline the skills named by reference that this host has" }),
    }),
    result: z.object({
      yaml: str,
      file_name: str.meta({ description: "A name for the file: `<slug>.agent.yaml`" }),
      inlined: z.array(str).meta({ description: "The skills written inline" }),
      omitted: z.array(z.object({ name: str, reason: str })).meta({ description: "Skills that stayed references although inlining was asked, and why" }),
    }),
    errors: ["agent_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
