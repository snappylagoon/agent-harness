
import type { AiCaller } from "@agent-harness/core";
import { ProjectRole } from "@agent-harness/core";
import { SessionAction, sessionAccess } from "@agent-harness/sessions/services";
import type { ISessionUnitOfWork, Session } from "@agent-harness/sessions";
import type { SessionEnv } from "@agent-harness/sessions/services";

export async function canSessionDo(host: { readonly tenant: string }, env: SessionEnv, caller: AiCaller, session: Session, action: SessionAction): Promise<boolean> {
  return session.tenant === host.tenant && (await sessionAccess(env, caller, session, action));
}

export async function canViewSession(host: { readonly tenant: string }, env: SessionEnv, caller: AiCaller, session: Session): Promise<boolean> {
  return await canSessionDo(host, env, caller, session, SessionAction.View);
}

export function isProjectMember(env: Pick<SessionEnv, "access">, caller: AiCaller, projectId: string): boolean {
  return env.access.visibility(caller).projects.has(projectId);
}

export const ROLE_INDEX_TTL_MS = 2000;

export class ProjectRoleIndex {
  private roles: ReadonlyMap<string, ReadonlyMap<string, ProjectRole>> = new Map();
  private at = Number.NEGATIVE_INFINITY;

  constructor(private readonly now: () => number = Date.now) {}

  invalidate(): void {
    this.at = Number.NEGATIVE_INFINITY;
  }

  of(caller: AiCaller): ReadonlyMap<string, ProjectRole> {
    return this.roles.get(caller.id) ?? new Map();
  }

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
