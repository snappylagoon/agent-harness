import { AgentRole, AiErrorCode, DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT, PROJECT_ORCHESTRATOR_TITLE, canonicalAgentId } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { ProjectAction, projectAllowed, SessionAction } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound } from "../Errors";
import { SessionState } from "../records";
import type { Session } from "../records";
import { createSession } from "./Sessions";
import { catalogEntryOf } from "./SessionAgentBinding";
import { resolveSessionProject } from "./SessionProjectBinding";
import { sessionAccess, type SessionEnv } from "./Support";

export type EnsureProjectOrchestratorInput = { readonly caller: AiCaller; readonly tenant: string; readonly projectId: string; readonly agentRef: string };
export type EnsureProjectOrchestratorOutput = { readonly session: Session; readonly created: boolean };

export async function ensureProjectOrchestrator(env: SessionEnv, input: EnsureProjectOrchestratorInput): Promise<EnsureProjectOrchestratorOutput> {
  const resolved = await resolveSessionProject(env, input.caller, input.tenant, input.projectId, undefined);
  const project = await env.uow.projects.get(input.tenant, resolved.id, { lock: true });
  if (project === null || !projectAllowed(env.access, input.caller, project, ProjectAction.View)) {
    throw new SessionNotFound(AiErrorCode.ProjectNotFound, "The project is no longer available.");
  }
  const memberships = await env.uow.sessionProjects.listByProject(project.id);
  for (const membership of memberships) {
    if (membership.workspace !== null) continue;
    const session = await env.uow.sessions.get(membership.sessionId, { lock: true });
    if (session === null || session.tenant !== input.tenant || session.sessionType !== "chat" || session.parentSessionId !== null || session.state !== SessionState.Active || !(await sessionAccess(env, input.caller, session, SessionAction.View)) || !(await sessionAccess(env, input.caller, session, SessionAction.Run))) continue;
    const currentProject = await env.uow.sessionProjects.get(session.id);
    if (currentProject?.projectId !== project.id || currentProject.workspace !== null) continue;
    const binding = await env.uow.sessionAgents.active(session.id, AgentRole.Primary);
    if (binding !== null && [DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT].includes(canonicalAgentId(binding.agentId))) return { session, created: false };
  }
  if (!projectAllowed(env.access, input.caller, project, ProjectAction.Admin)) {
    throw new SessionForbidden(AiErrorCode.ProjectForbidden, "Creating the project Orchestrator requires project edit access.");
  }
  const candidate = await env.agentCatalog?.get(DEFAULT_PROJECT_AGENT);
  const agentId = candidate == null ? LEGACY_PROJECT_AGENT : DEFAULT_PROJECT_AGENT;
  await catalogEntryOf(env, agentId);
  const made = await createSession(env, {
    caller: input.caller, tenant: input.tenant, agentRef: input.agentRef,
    project: project.id, agent: agentId, title: PROJECT_ORCHESTRATOR_TITLE,
    idempotencyKey: JSON.stringify(["project_orchestrator", project.id, input.caller.id]),
  });
  const membership = await env.uow.sessionProjects.get(made.session.id);
  const binding = await env.uow.sessionAgents.active(made.session.id, AgentRole.Primary);
  if (membership?.projectId !== project.id || membership.workspace !== null || binding?.agentId !== agentId || made.session.state !== SessionState.Active) {
    throw new SessionConflict(AiErrorCode.ProjectConflict, "The previous project Orchestrator changed; open or restore it before retrying setup.");
  }
  return { session: made.session, created: made.created };
}
