import type { AiCaller } from "@agent-harness/core/Authoring";
import { ProjectRole } from "@agent-harness/core/Projects";
import { allowed, SessionAction, type SessionMembership } from "../Access";
import { SessionForbidden, SessionNotFound } from "../Errors";
import type { Session } from "../records";
import type { SessionEnv } from "./Support";

export async function loadSession(
  env: SessionEnv,
  sessionId: string,
  caller: AiCaller,
  options: { readonly lock?: boolean; readonly action?: SessionAction } = {},
): Promise<Session> {
  const action = options.action ?? SessionAction.View;
  const found = await env.uow.sessions.get(sessionId, { lock: options.lock ?? false });
  if (found === null || !(await mayView(env, caller, found))) {
    throw new SessionNotFound("session_not_found", `no session ${sessionId}`);
  }
  if (action !== SessionAction.View && !(await sessionAccess(env, caller, found, action))) {
    throw new SessionForbidden("session_forbidden", `you may view this session but not ${action} it`);
  }
  return found;
}

const SUBAGENT_TYPE = "subagent";

async function membershipOf(env: Pick<SessionEnv, "uow">, caller: AiCaller, session: Session): Promise<SessionMembership | null> {
  const binding = await env.uow.sessionProjects.get(session.id);
  if (binding === null) {
    return null;
  }
  const project = await env.uow.projects.get(session.tenant, binding.projectId);
  if (project === null) {
    return null;
  }
  if (project.ownerId === caller.id) {
    return { projectId: project.id, role: ProjectRole.Owner };
  }
  const people = await env.uow.projectPeople.list(project.id);
  return { projectId: project.id, role: people.find((one) => one.person === caller.id)?.role ?? null };
}

async function decide(env: Pick<SessionEnv, "uow" | "access">, caller: AiCaller, session: Session, action: SessionAction): Promise<boolean> {
  const policy = env.access;
  const hasIn =
    action === SessionAction.View
      ? policy.canViewIn !== undefined
      : action === SessionAction.Run
        ? policy.canRunIn !== undefined
        : policy.canAdminIn !== undefined;
  if (!hasIn) {
    return allowed(policy, caller, session, action);
  }
  const membership = await membershipOf(env, caller, session);
  switch (action) {
    case SessionAction.View:
      return policy.canViewIn?.(caller, session, membership) ?? false;
    case SessionAction.Run:
      return policy.canRunIn?.(caller, session, membership) ?? false;
    default:
      return policy.canAdminIn?.(caller, session, membership) ?? false;
  }
}

export async function sessionAccess(env: Pick<SessionEnv, "uow" | "access">, caller: AiCaller, session: Session, action: SessionAction): Promise<boolean> {
  let current = session;
  for (let depth = 0; depth < 16; depth += 1) {
    if (await decide(env, caller, current, action)) {
      return true;
    }
    if (action !== SessionAction.View || current.sessionType !== SUBAGENT_TYPE || current.parentSessionId === null) {
      return false;
    }
    const parent = await env.uow.sessions.get(current.parentSessionId);
    if (parent === null) {
      return false;
    }
    current = parent;
  }
  return false;
}

async function mayView(env: SessionEnv, caller: AiCaller, session: Session): Promise<boolean> {
  return await sessionAccess(env, caller, session, SessionAction.View);
}
