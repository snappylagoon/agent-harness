
import { AgentRole, AiErrorCode, canonicalAgentId } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { type AgentCatalogEntry, agentIsMissing } from "../AgentCatalog";
import { SessionAction } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import { SessionState, newSessionAgent } from "../records";
import type { Session, SessionAgent } from "../records";
import { browserRecordRevision } from "../BrowserProfileResolution";
import { computerRecordRevision } from "../ComputerProfileResolution";
import { activeBindingOf } from "../EffectiveAgent";
import { agentLayerWidenings } from "../SettingsGuard";
import { agentLayerOf, effectiveConfig } from "../SettingsLadder";
import { loadSession, requireState } from "./Support";
import type { SessionEnv } from "./Support";

export type GetSessionAgentInput = { readonly caller: AiCaller; readonly sessionId: string };
export type GetSessionAgentOutput = { readonly binding: SessionAgent | null };

export async function getSessionAgent(env: SessionEnv, input: GetSessionAgentInput): Promise<GetSessionAgentOutput> {
  const session = await loadSession(env, input.sessionId, input.caller);
  return { binding: await activeBindingOf(env.uow, session.id) };
}

export async function listSessionAgentHistory(
  env: SessionEnv,
  input: GetSessionAgentInput,
): Promise<{ readonly items: readonly SessionAgent[] }> {
  const session = await loadSession(env, input.sessionId, input.caller);
  return { items: await env.uow.sessionAgents.history(session.id) };
}

export async function catalogEntryOf(env: SessionEnv, agentId: string): Promise<AgentCatalogEntry> {
  const entry = env.agentCatalog === undefined || env.agentCatalog === null ? null : await env.agentCatalog.get(canonicalAgentId(agentId));
  if (entry === null) {
    throw new SessionNotFound("agent_not_found", `no agent '${agentId}' in the catalog`);
  }
  const missing = await entry.missing();
  if (agentIsMissing(missing)) {
    const parts = [
      ...(missing.skills.length > 0 ? [`skills ${missing.skills.join(", ")}`] : []),
      ...(missing.mcp.length > 0 ? [`MCP servers ${missing.mcp.join(", ")}`] : []),
      ...(missing.tools.length > 0 ? [`tools ${missing.tools.join(", ")}`] : []),
    ];
    throw new SessionRefused(AiErrorCode.AgentUnresolved, `agent '${agentId}' needs what this host does not have: ${parts.join("; ")}`, {
      agent: agentId,
      skills: [...missing.skills],
      mcp: [...missing.mcp],
      tools: [...missing.tools],
    });
  }
  return entry;
}

export async function snapshotSessionAgent(
  env: SessionEnv,
  session: Session,
  agentId: string,
  by: AiCaller,
  role: AgentRole = AgentRole.Primary,
): Promise<SessionAgent> {
  const entry = await catalogEntryOf(env, agentId);
  const profileName = entry.definition.browser_profile;
  const profile = profileName === undefined ? null : await env.uow.browserProfiles.getByName(profileName);
  const computerName = entry.definition.computer_profile;
  const computerProfile = computerName === undefined ? null : await env.uow.computerProfiles.getByName(computerName);
  const binding = newSessionAgent({
    tenant: session.tenant,
    sessionId: session.id,
    agentId: canonicalAgentId(agentId),
    agentRevision: entry.revision,
    role,
    definitionSnapshot: {
      definition: entry.definition,
      instructions: entry.definition.instructions ?? entry.instructionsText ?? "",
      skills: (entry.definition.skills ?? []).flatMap((skill) =>
        typeof skill === "string" ? [{ name: skill, hash: null }] : "body" in skill ? [] : [{ name: skill.name, hash: skill.hash ?? null }],
      ),
      ...(profileName === undefined ? {} : { browserProfile: { name: profileName, revision: profile === null ? null : browserRecordRevision(profile) } }),
      ...(computerName === undefined ? {} : { computerProfile: { name: computerName, revision: computerProfile === null ? null : computerRecordRevision(computerProfile) } }),
    },
    boundAt: env.clock.now(),
    boundBy: by.id,
  });
  const layer = agentLayerOf(binding);
  if (layer !== null) {
    const wider = agentLayerWidenings(effectiveConfig(await env.uow.sessionTypes.latestSettings(session.sessionType)), layer);
    if (wider.length > 0) {
      throw new SessionForbidden(
        "session_settings_forbidden",
        `agent '${agentId}' would make this session more permissive than its type (${wider.join(", ")}): an agent only narrows`,
      );
    }
  }
  return binding;
}

export async function bindAgentToSession(
  env: SessionEnv,
  session: Session,
  agentId: string,
  by: AiCaller,
  role: AgentRole = AgentRole.Primary,
): Promise<{ readonly binding: SessionAgent; readonly previous: SessionAgent | null }> {
  const binding = await snapshotSessionAgent(env, session, agentId, by, role);
  const previous = await env.uow.sessionAgents.active(session.id, role);
  if (previous !== null) {
    await env.uow.sessionAgents.end(previous.id, env.clock.now());
  }
  await env.uow.sessionAgents.add(binding);
  return { binding, previous };
}

export type BindSessionAgentInput = { readonly caller: AiCaller; readonly sessionId: string; readonly agentId: string };
export type BindSessionAgentOutput = { readonly binding: SessionAgent; readonly previous: SessionAgent | null };

export async function bindSessionAgent(env: SessionEnv, input: BindSessionAgentInput): Promise<BindSessionAgentOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  requireState(session, [SessionState.Active], "bind an agent to");
  await requireNoTurnInFlight(env, session);
  return await bindAgentToSession(env, session, input.agentId, input.caller);
}

export type UnbindSessionAgentOutput = { readonly unbound: boolean; readonly previous: SessionAgent | null };

export async function unbindSessionAgent(env: SessionEnv, input: GetSessionAgentInput): Promise<UnbindSessionAgentOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  await requireNoTurnInFlight(env, session);
  const previous = await env.uow.sessionAgents.active(session.id, AgentRole.Primary);
  if (previous === null) {
    return { unbound: false, previous: null };
  }
  await env.uow.sessionAgents.end(previous.id, env.clock.now());
  return { unbound: true, previous };
}

async function requireNoTurnInFlight(env: SessionEnv, session: Session): Promise<void> {
  if (await env.uow.turns.inFlight(session.id)) {
    throw new SessionConflict("turn_in_flight", "a turn of this session is still running or waiting: change its agent when it ends");
  }
}
