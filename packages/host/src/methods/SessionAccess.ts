/**
 * Who may see one session, for the doors that are not a session service: the watches, the streams, the event log and the notifications.
 * They ask `canViewSession` (the services' own resolver, `sessionAccess`, plus the host's tenant), so a watch cannot disagree with a read.
 * With `HostOptions.projectRoles` the host mounts `ProjectTeam`, which reads the caller's roles from `ProjectRoleIndex`.
 */

import type { AiCaller } from "@agent-harness/core";
import { ProjectRole } from "@agent-harness/core";
import { SessionAction, sessionAccess } from "@agent-harness/sessions/services";
import type { ISessionUnitOfWork, Session } from "@agent-harness/sessions";
import type { SessionEnv } from "@agent-harness/sessions/services";

/** Whether the caller may do `action` to the session now: the session is of the host's tenant and the policy (with the project role) allows it. */
export async function canSessionDo(host: { readonly tenant: string }, env: SessionEnv, caller: AiCaller, session: Session, action: SessionAction): Promise<boolean> {
  return session.tenant === host.tenant && (await sessionAccess(env, caller, session, action));
}

/** `canSessionDo` for viewing: the one question watches, streams, events and notifications ask. */
export async function canViewSession(host: { readonly tenant: string }, env: SessionEnv, caller: AiCaller, session: Session): Promise<boolean> {
  return await canSessionDo(host, env, caller, session, SessionAction.View);
}

/** Whether the policy lists the project among the caller's own (a member under `ProjectTeam`; never under the owner-only policy). */
export function isProjectMember(env: Pick<SessionEnv, "access">, caller: AiCaller, projectId: string): boolean {
  return env.access.visibility(caller).projects.has(projectId);
}

/** How long the roles are kept before they are read again: a change made by another process shows within it. */
export const ROLE_INDEX_TTL_MS = 2000;

/**
 * The project roles of every person of the host's tenant (the owner of a project is its `owner`), read in a unit of work and kept
 * briefly because a policy is synchronous. The host drops it when it changes the people or the projects itself (`invalidate`).
 */
export class ProjectRoleIndex {
  private roles: ReadonlyMap<string, ReadonlyMap<string, ProjectRole>> = new Map();
  private at = Number.NEGATIVE_INFINITY;

  constructor(private readonly now: () => number = Date.now) {}

  invalidate(): void {
    this.at = Number.NEGATIVE_INFINITY;
  }

  /** The caller's projects and roles, as last read. */
  of(caller: AiCaller): ReadonlyMap<string, ProjectRole> {
    return this.roles.get(caller.id) ?? new Map();
  }

  /** Read the roles again when they are older than the TTL or were invalidated. */
  async refresh(uow: Pick<ISessionUnitOfWork, "projects" | "projectPeople">, tenant: string): Promise<void> {
    if (this.now() - this.at < ROLE_INDEX_TTL_MS) {
      return;
    }
    const next = new Map<string, Map<string, ProjectRole>>();
    const put = (person: string, projectId: string, role: ProjectRole): void => {
      const mine = next.get(person) ?? new Map<string, ProjectRole>();
      mine.set(projectId, role);
      next.set(person, mine);
    };
    for (const project of await uow.projects.list(tenant)) {
      for (const one of await uow.projectPeople.list(project.id)) {
        put(one.person, project.id, one.role);
      }
      if (project.ownerId !== null) {
        put(project.ownerId, project.id, ProjectRole.Owner);
      }
    }
    this.roles = next;
    this.at = this.now();
  }
}
