import type { AiCaller } from "@agent-harness/core/Authoring";
import { decideSession, SessionAction } from "../Access";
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

export async function sessionAccess(env: Pick<SessionEnv, "uow" | "access">, caller: AiCaller, session: Session, action: SessionAction): Promise<boolean> {
  let current = session;
  for (let depth = 0; depth < 16; depth += 1) {
    if (await decideSession(env, caller, current, action)) {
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
