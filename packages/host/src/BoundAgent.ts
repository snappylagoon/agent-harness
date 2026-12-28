
import { AiErrorCode, CATALOG_AGENT_PREFIX, ISSUE_TOOL_NAMES, agentRevision, agentRoleOf, assignableAgentsOf, canonicalAgentId } from "@agent-harness/core";
import type { AgentDefinition } from "@agent-harness/core";
import { ASK_USER_QUESTION, type AiAgent, type AgentAssignment, AiSkillSchema, type AiSkill } from "@agent-harness/agent";
import { HARNESS_IDS, HARNESS_NAME, isResolvedModel, resolveAddress, type HarnessId } from "@agent-harness/core";
import type { IAssignmentOptions, IKernel } from "@agent-harness/kernel";
import type { HarnessModelList } from "@agent-harness/harnesses";
import type { AgentForOptions, AgentMissing, IAgentCatalog, Session, SessionAgent } from "@agent-harness/sessions";
import { SessionRefused } from "@agent-harness/sessions/services";
import type { HostCouncil } from "./HostCouncil";
import type { HostProviders } from "./HostProviders";
import { hostProviders } from "./ProvidersBindings";
import { resolvePersonality } from "./Personalities";

type Root = IKernel["root"];

export type AgentOverlay = {
  readonly revision: string;
  readonly definition: Readonly<Record<string, unknown>>;
  readonly instructions: string;
  readonly skillNames: readonly string[] | null;
  readonly bootstrapSkill?: string;
  readonly inlineSkills: readonly AiSkill[];
  readonly mcp: readonly string[] | null;
  readonly extraTools: readonly string[];
};

export type AgentOverlayFor = (session: Session, options: AgentForOptions) => AgentOverlay | null | Promise<AgentOverlay | null>;

const skillIdOf = (entry: NonNullable<AgentDefinition["skills"]>[number]): string | null => (typeof entry === "string" ? entry : "body" in entry ? null : entry.name);

export function missingOf(root: Root, definition: AgentDefinition): AgentMissing {
  const skills = (definition.skills ?? []).flatMap((entry) => {
    const id = skillIdOf(entry);
    return id === null || root.skills.get(id) !== undefined ? [] : [id];
  });
  if (definition.bootstrap_skill !== undefined && root.skills.get(definition.bootstrap_skill) === undefined && !skills.includes(definition.bootstrap_skill)) {
    skills.push(definition.bootstrap_skill);
  }
  const servers = (root.get("mcp") as { servers: { list(): readonly { id: string; status: string }[] } } | undefined)?.servers.list() ?? [];
  const mcp = (definition.mcp ?? []).filter((name) => servers.find((server) => server.id === name)?.status !== "connected");
  const optionalPluginTools = new Set<string>(ISSUE_TOOL_NAMES);
  const known = new Set([...root.tools.ids(), ASK_USER_QUESTION]);
  const tools = (definition.tools?.enabled ?? []).filter((name) => !known.has(name) && !optionalPluginTools.has(name));
  return { skills, mcp, tools };
}

function inlineSkillOf(skill: Extract<NonNullable<AgentDefinition["skills"]>[number], { body: string }>): AiSkill {
  return AiSkillSchema.parse({ name: skill.name, description: skill.description, template: skill.body, directory: "", files: skill.files ?? {}, loading: "on_demand" });
}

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
    ...(definition.bootstrap_skill === undefined ? {} : { bootstrapSkill: definition.bootstrap_skill }),
    skillNames: skills === undefined ? null : skills.flatMap((entry) => skillIdOf(entry) ?? []),
    inlineSkills: (skills ?? []).flatMap((entry) => (typeof entry !== "string" && "body" in entry ? [inlineSkillOf(entry)] : [])),
    mcp: definition.mcp ?? null,
    extraTools,
  };
}

export function boundAgentOverlay(root: Root, council: HostCouncil): AgentOverlayFor {
  return async (session, options) => {
    const binding = options.binding;
    if (binding == null || agentRoleOf(binding.role) === null) return null;
    const overlay = overlayOf(root, binding);
    // isCouncilConversation is false for children (parentSessionId check): only the council parent skips personality.
    const personality = options.personalityResolved || council.isConversation(session) ? null
      : await resolvePersonality(root, council, session.ownerId, binding.agentId, binding.definitionSnapshot.definition);
    return personality === null ? overlay : { ...overlay, instructions: [overlay.instructions, personality.text].filter(Boolean).join("\n\n") };
  };
}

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

export { DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT } from "@agent-harness/core";

export type CatalogLead = { readonly id: string | null; readonly delegates: readonly string[] };

export type AssignableCatalogLead = { readonly id: string | null; readonly assignableAgents: readonly string[] };

/** The configured catalog ids a lead may start, or every agent when it names none. */
export const leadAssignableAgentIds = (root: Root, lead: CatalogLead | AssignableCatalogLead): readonly string[] => {
  const ids = "assignableAgents" in lead ? lead.assignableAgents : lead.delegates;
  return ids.length > 0 ? ids : root.agents.list().map(({ id }) => id);
};

export function catalogLeadOf(bound: AgentOverlay | null): CatalogLead & AssignableCatalogLead {
  if (bound === null) {
    return { id: null, assignableAgents: [], delegates: [] };
  }
  const snapshot = bound.definition as { readonly agent?: unknown; readonly definition?: Pick<AgentDefinition, "assignableAgents" | "delegates"> };
  const assignableAgents = assignableAgentsOf(snapshot.definition ?? {});
  return { id: typeof snapshot.agent === "string" ? snapshot.agent : null, assignableAgents, delegates: assignableAgents };
}

const modelRefusal = (root: Root, providers: HostProviders) => async (address: string): Promise<string | null> => {
  const resolved = await resolveAddress(providers.catalogue(root), address);
  return isResolvedModel(resolved) ? null : `model: ${resolved.message}`;
};

export { CATALOG_AGENT_PREFIX, CATALOG_DELEGATE_PREFIX } from "@agent-harness/core";

export const catalogAssignmentName = (id: string): string => `${CATALOG_AGENT_PREFIX}${id.replaceAll(/[^A-Za-z0-9_-]/g, "_")}`;

export type DelegateModels = (id: HarnessId) => Promise<HarnessModelList | undefined>;

export function delegateSelection(harness: string, models: DelegateModels): NonNullable<AgentAssignment["selection"]> {
  return {
    harness,
    async validateNative(name, model, reasoning) {
      const id = HARNESS_IDS.find(candidate => candidate === name);
      const list = id === undefined ? undefined : await models(id);
      if (!list?.models.length) return `harness: no models available for '${name}'`;
      const row = list.models.find(item => item.id === model);
      if (!row) return `model: '${model}' is not listed by '${name}'. Choose one of ${list.models.map(item => item.id).join(", ")}`;
      if (reasoning !== undefined && !row.reasoning?.supportedEfforts.includes(reasoning)) {
        return `reasoning: '${name}' model '${model}' does not advertise '${reasoning}'`;
      }
      return null;
    },
  };
}

export function catalogAssignments(root: Root, placeholder: AiAgent, taken: ReadonlySet<string>, lead: CatalogLead | AssignableCatalogLead, maxRunning: number | undefined = undefined, optionsOf: (agentId: string) => IAssignmentOptions, grouped = true, selection = delegateSelection(HARNESS_NAME, async () => undefined), providers: HostProviders = hostProviders): AgentAssignment[] {
  const catalog = hostAgentCatalog(root);
  const out: AgentAssignment[] = [];
  const allowed = new Set(("assignableAgents" in lead ? lead.assignableAgents : lead.delegates).map(canonicalAgentId));
  if (lead.id === null && allowed.size === 0) return out;
  for (const { id, entry } of root.agents.list()) {
    if (allowed.size > 0 && !allowed.has(id)) {
      continue;
    }
    const name = catalogAssignmentName(id);
    const found = catalog.get(id) as { missing(): AgentMissing } | null;
    const missing = found === null ? null : found.missing();
    if (taken.has(name) || missing === null || missing.skills.length + missing.mcp.length + missing.tools.length > 0) {
      continue;
    }
    const definition = entry.definition as AgentDefinition;
    out.push({ name, description: definition.description, agent: placeholder, agentId: id, grouped, background: true, ...(maxRunning === undefined ? {} : { maxRunning }), selection, validateModel: modelRefusal(root, providers), ...optionsOf(id), ...(definition.instructions === undefined ? {} : { instructions: definition.instructions }) });
  }
  return out;
}

export const leadDelegateIds = leadAssignableAgentIds;
export const catalogDelegateName = catalogAssignmentName;
export const catalogDelegates = catalogAssignments;
