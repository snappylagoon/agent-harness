/**
 * Running a turn as a bound agent (docs/AGENTS.md, "Binding"): the overlay a binding lays over the host's one agent, the check that
 * what it names is here, and the catalog the host gives bind.
 *
 * The overlay is a layer over `registryAgentSource`, not a second agent: the registry path keeps its tool names (`<server>___<tool>`),
 * its system prompt and its folder note. What the overlay changes is the instructions (appended), the skills mounted (a selection by
 * name, plus the inline ones), the MCP servers whose tools are offered, and the revision and snapshot the turn records. The model,
 * reasoning, limits, approvals and the enabled tools go through the settings ladder (`agentLayerOf`), not through here.
 */

import { AgentRole, AiErrorCode, ISSUE_TOOL_NAMES, agentRevision } from "@agent-harness/core";
import type { AgentDefinition } from "@agent-harness/core";
import { ASK_USER_QUESTION, type AiAgent, type AiDelegate, AiSkillSchema, type AiSkill } from "@agent-harness/agent";
import { isResolvedModel, resolveAddress } from "@agent-harness/core";
import type { IDelegateOptions, IKernel } from "@agent-harness/kernel";
import { registryCatalogue } from "@agent-harness/plugin-providers";
import type { AgentForOptions, AgentMissing, IAgentCatalog, Session, SessionAgent } from "@agent-harness/sessions";
import { SessionRefused } from "@agent-harness/sessions/services";

type Root = IKernel["root"];

/** What a binding lays over the host's agent for one turn. Absent members leave the host's own. */
export type AgentOverlay = {
  /** The revision and snapshot the turn records (`turn.agentRevision`, `turn.snapshot.definition`). */
  readonly revision: string;
  readonly definition: Readonly<Record<string, unknown>>;
  /** Appended after the system prompt and the host agent's own instructions. */
  readonly instructions: string;
  /** Registry skills mounted, by id; null: every one. */
  readonly skillNames: readonly string[] | null;
  /** Skills that travel in the agent's file. */
  readonly inlineSkills: readonly AiSkill[];
  /** The MCP servers whose tools are offered; null: every one. */
  readonly mcp: readonly string[] | null;
  /** Optional tools contributed by active plugins for this agent (e.g. Task Board's `issue_*` tools). */
  readonly extraTools: readonly string[];
};

/** What the host's overlay hook is: asked at each turn, null for a session that runs as the host's one agent. */
export type AgentOverlayFor = (session: Session, options: AgentForOptions) => AgentOverlay | null | Promise<AgentOverlay | null>;

const skillIdOf = (entry: NonNullable<AgentDefinition["skills"]>[number]): string | null => (typeof entry === "string" ? entry : "body" in entry ? null : entry.name);

/** What `definition` names that this host does not have now: skills not in the `skills` registry, servers not connected, tools not registered. */
export function missingOf(root: Root, definition: AgentDefinition): AgentMissing {
  const skills = (definition.skills ?? []).flatMap((entry) => {
    const id = skillIdOf(entry);
    return id === null || root.skills.get(id) !== undefined ? [] : [id];
  });
  const servers = (root.get("mcp") as { servers: { list(): readonly { id: string; status: string }[] } } | undefined)?.servers.list() ?? [];
  const mcp = (definition.mcp ?? []).filter((name) => servers.find((server) => server.id === name)?.status !== "connected");
  // `ask_user_question` is a client tool; legacy session snapshots may also name optional plugin-owned issue tools
  const optionalPluginTools = new Set<string>(ISSUE_TOOL_NAMES);
  const known = new Set([...root.tools.ids(), ASK_USER_QUESTION]);
  const tools = (definition.tools?.enabled ?? []).filter((name) => !known.has(name) && !optionalPluginTools.has(name));
  return { skills, mcp, tools };
}

function inlineSkillOf(skill: Extract<NonNullable<AgentDefinition["skills"]>[number], { body: string }>): AiSkill {
  return AiSkillSchema.parse({ name: skill.name, description: skill.description, template: skill.body, directory: "", files: skill.files ?? {}, loading: "on_demand" });
}

/**
 * The overlay of a binding, or `agent_unresolved` (the same error bind raises) when what the snapshot names is no longer here: a
 * skill folder that was refused, a server that is not connected. The next turn refuses rather than silently lose a skill.
 */
export function overlayOf(root: Root, binding: SessionAgent): AgentOverlay {
  const { definition, instructions } = binding.definitionSnapshot;
  const missing = missingOf(root, definition);
  if (missing.skills.length + missing.mcp.length + missing.tools.length > 0) {
    throw new SessionRefused(AiErrorCode.AgentUnresolved, `agent '${binding.agentId}' needs what this host does not have now`, {
      agent: binding.agentId,
      skills: [...missing.skills],
      mcp: [...missing.mcp],
      tools: [...missing.tools],
    });
  }
  const extensions = root.get("agentExtensions")?.forAgent(binding.agentId) ?? [];
  const mergedInstructions = [instructions, ...extensions.map((ext) => ext.instructions ?? "")]
    .filter((part) => part !== "")
    .join("\n");
  const registered = new Set(root.tools.ids());
  const extraTools = [...new Set(extensions.flatMap((ext) => ext.tools ?? []).filter((name) => registered.has(name)))];
  const skills = definition.skills;
  return {
    revision: binding.agentRevision,
    definition: { agent: binding.agentId, revision: binding.agentRevision, ...binding.definitionSnapshot },
    instructions: mergedInstructions,
    skillNames: skills === undefined ? null : skills.flatMap((entry) => skillIdOf(entry) ?? []),
    inlineSkills: (skills ?? []).flatMap((entry) => (typeof entry !== "string" && "body" in entry ? [inlineSkillOf(entry)] : [])),
    mcp: definition.mcp ?? null,
    extraTools,
  };
}

/** The overlay hook of the host: a session with an active primary binding runs as that agent. */
export function boundAgentOverlay(root: Root): AgentOverlayFor {
  return (_session, options) => (options.binding === undefined || options.binding === null || (options.binding.role !== AgentRole.Primary && options.binding.role !== AgentRole.Delegate) ? null : overlayOf(root, options.binding));
}

/**
 * The tool ids a bound agent is offered: the registry's, without the tools of an MCP server the agent did not name (a tool of
 * server `s` is `s___<tool>`). `base` is the host agent's own allowlist, which only narrows further. Computed per turn: servers connect later.
 */
export function toolsOfOverlay(root: Root, overlay: AgentOverlay, base: readonly string[] | undefined): readonly string[] | undefined {
  const expanded = base === undefined ? undefined : overlay.extraTools.length === 0 ? base : [...new Set([...base, ...overlay.extraTools])];
  if (overlay.mcp === null) {
    return expanded;
  }
  const servers = ((root.get("mcp") as { servers: { list(): readonly { id: string }[] } } | undefined)?.servers.list() ?? []).map((server) => server.id);
  const dropped = servers.filter((id) => !overlay.mcp!.includes(id)).map((id) => `${id}___`);
  const ids = root.tools.ids().filter((id) => !dropped.some((prefix) => id.startsWith(prefix)) && (expanded === undefined || expanded.includes(id)));
  return ids;
}

/**
 * `IAgentCatalog` over the host's `agents` registry, when a plugin provides one (the agents directory); with none, every `get` is
 * null and nothing can be bound. An entry is the definition itself or `{ definition, revision? }`; the revision is computed when the
 * entry has none.
 */
export function hostAgentCatalog(root: Root): IAgentCatalog {
  return {
    get(id) {
      const registry = root.get("agents" as never) as { get(id: string): unknown } | undefined;
      const found = registry?.get(id) as Record<string, unknown> | undefined;
      if (found === undefined || found === null) {
        return null;
      }
      const definition = (typeof found["definition"] === "object" && found["definition"] !== null ? found["definition"] : found) as AgentDefinition;
      const revision = typeof found["revision"] === "string" ? found["revision"] : agentRevision(definition);
      const instructionsText = typeof found["instructionsText"] === "string" ? found["instructionsText"] : undefined;
      return { definition, revision, ...(instructionsText === undefined ? {} : { instructionsText }), missing: () => missingOf(root, definition) };
    },
  };
}

/** The shipped catalog agent every chat, in a project or not, is bound to when none is asked for (only when the catalog has it). */
export { DEFAULT_PROJECT_AGENT } from "@agent-harness/core";

/** The agent a turn runs as: its id (null when unbound) and the catalog ids it may delegate to. */
export type CatalogLead = { readonly id: string | null; readonly delegates: readonly string[] };

/** The lead of a bound turn: the agent of the overlay and the `delegates` of its snapshot; none when nothing is bound. */
export function catalogLeadOf(bound: AgentOverlay | null): CatalogLead {
  if (bound === null) {
    return { id: null, delegates: [] };
  }
  const snapshot = bound.definition as { readonly agent?: unknown; readonly definition?: { readonly delegates?: readonly string[] } };
  return { id: typeof snapshot.agent === "string" ? snapshot.agent : null, delegates: snapshot.definition?.delegates ?? [] };
}

/** Why a model address cannot run a delegate (the catalogue's own words), or null when it can: what a delegate's optional `model` is checked with. */
const modelRefusal = (root: Root) => async (address: string): Promise<string | null> => {
  const resolved = await resolveAddress(registryCatalogue(root), address);
  return isResolvedModel(resolved) ? null : resolved.message;
};

/** A tool name for a catalog id: letters, digits, `_` and `-` (a bundle's `bundle:agent` has a colon). */
/** What every catalog delegate's tool name starts with: the one place the prefix is spelled (a hook matches on it). */
export const CATALOG_DELEGATE_PREFIX = "agent_";

export const catalogDelegateName = (id: string): string => `${CATALOG_DELEGATE_PREFIX}${id.replaceAll(/[^A-Za-z0-9_-]/g, "_")}`;

/**
 * The catalog's agents the lead names in its `delegates` allowlist, as delegates of the lead (never the lead itself), each with its `description` as the routing text the model reads.
 * Every one runs in the background, so a delegation never blocks the chat. A lead that is unbound or names none is offered none. A delegate runs as
 * the agent (`agentId`: the child session is bound with role `delegate`); `placeholder` is what runs it only where no session host
 * does. `optionsOf` gives each delegate's `issue` and `taskFolder` options by catalog id (the host folds them from the plugins' delegate options, `PluginDelegates.ts`); `{}` leaves them out. `maxRunning` is the cap of delegates running at once in the chat; unset, there is no cap. An agent this host cannot run (it names what is missing) is not offered; a name already taken by another delegate is left alone.
 */
export function catalogDelegates(root: Root, placeholder: AiAgent, taken: ReadonlySet<string>, lead: CatalogLead, maxRunning: number | undefined = undefined, optionsOf: (agentId: string) => IDelegateOptions): AiDelegate[] {
  const catalog = hostAgentCatalog(root);
  const out: AiDelegate[] = [];
  for (const { id, entry } of root.agents.list()) {
    if (id === lead.id || !lead.delegates.includes(id)) {
      continue;
    }
    const name = catalogDelegateName(id);
    const found = catalog.get(id) as { missing(): AgentMissing } | null;
    const missing = found === null ? null : found.missing();
    if (taken.has(name) || missing === null || missing.skills.length + missing.mcp.length + missing.tools.length > 0) {
      continue;
    }
    const definition = entry.definition as AgentDefinition;
    out.push({ name, description: definition.description, agent: placeholder, agentId: id, background: true, ...(maxRunning === undefined ? {} : { maxRunning }), validateModel: modelRefusal(root), ...optionsOf(id), ...(definition.instructions === undefined ? {} : { instructions: definition.instructions }) });
  }
  return out;
}
