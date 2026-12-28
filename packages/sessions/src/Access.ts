
import { ProjectRole } from "@agent-harness/core/Projects";
import type { AiCaller } from "@agent-harness/core/Authoring";
import type { Project } from "./records/Project";
import type { ProjectPerson } from "./records/ProjectPerson";
import type { Session } from "./records/Session";

export const SessionAction = {
  View: "view",
  Run: "run",
  Admin: "admin",
  SearchMemory: "search_memory",
  SearchHistory: "search_history",
  ReadFull: "read_full",
} as const;
export type SessionAction = (typeof SessionAction)[keyof typeof SessionAction];

export type Visibility = {
  readonly everything: boolean;
  readonly ownerIds: ReadonlySet<string>;
  readonly labels: Readonly<Record<string, ReadonlySet<string>>>;
  readonly projects: ReadonlyMap<string, ProjectRole>;
  readonly tenant: string | null;
};

export type SessionMembership = { readonly projectId: string; readonly role: ProjectRole | null };

export type VisibilityInit = {
  readonly everything?: boolean;
  readonly ownerIds?: Iterable<string>;
  readonly labels?: Readonly<Record<string, Iterable<string>>>;
  readonly projects?: Iterable<readonly [string, ProjectRole]>;
  readonly tenant?: string | null;
};

export function createVisibility(init: VisibilityInit = {}): Visibility {
  return {
    everything: init.everything ?? false,
    ownerIds: new Set(init.ownerIds ?? []),
    labels: Object.fromEntries(Object.entries(init.labels ?? {}).map(([key, values]) => [key, new Set(values)])),
    projects: new Map(init.projects ?? []),
    tenant: init.tenant ?? null,
  };
}

export function visibilityNothing(visibility: Visibility): boolean {
  return (
    !visibility.everything &&
    visibility.ownerIds.size === 0 &&
    visibility.projects.size === 0 &&
    !Object.values(visibility.labels).some((values) => values.size > 0)
  );
}

export function visibilityAllows(visibility: Visibility, session: Session, membership: SessionMembership | null = null): boolean {
  if (visibility.tenant !== null && session.tenant !== visibility.tenant) {
    return false;
  }
  return (
    visibility.everything ||
    visibility.ownerIds.has(session.ownerId) ||
    (membership !== null && visibility.projects.has(membership.projectId)) ||
    Object.entries(visibility.labels).some(([key, values]) => {
      const label = session.labels[key];
      return label !== undefined && values.has(label);
    })
  );
}

export const ProjectAction = {
  View: "view",
  Admin: "admin",
} as const;
export type ProjectAction = (typeof ProjectAction)[keyof typeof ProjectAction];

export interface IAccessPolicy {
  canView(caller: AiCaller, session: Session): boolean;

  canRun(caller: AiCaller, session: Session): boolean;

  canAdmin(caller: AiCaller, session: Session): boolean;

  canViewIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;

  canRunIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;

  canAdminIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;

  canSearchMemory(caller: AiCaller): boolean;

  canSearchHistory(caller: AiCaller): boolean;

  canReadFull(caller: AiCaller): boolean;

  canConfigureTypes?(caller: AiCaller): boolean;

  canProject?(caller: AiCaller, project: Project, action: ProjectAction): boolean;

  visibility(caller: AiCaller): Visibility;
}

export class OwnerOnly implements IAccessPolicy {
  /**
   * @param tenant the tenant this policy serves, or a function giving it now (a host's tenant can be remounted): a session of
   * another tenant is never viewable and the visibility is bound to it. Null (the default): no tenant to bind.
   */
  constructor(private readonly tenant: string | (() => string | null) | null = null) {}

  protected tenantOf(): string | null {
    return this.tenantNow();
  }

  private tenantNow(): string | null {
    return typeof this.tenant === "function" ? this.tenant() : this.tenant;
  }

  canView(caller: AiCaller, session: Session): boolean {
    const tenant = this.tenantNow();
    return session.ownerId === caller.id && (tenant === null || session.tenant === tenant);
  }

  canRun(caller: AiCaller, session: Session): boolean {
    return this.canView(caller, session);
  }

  canAdmin(caller: AiCaller, session: Session): boolean {
    return this.canView(caller, session);
  }

  canSearchMemory(): boolean {
    return true;
  }

  canSearchHistory(): boolean {
    return true;
  }

  canReadFull(): boolean {
    return true;
  }

  canProject(caller: AiCaller, project: Project): boolean {
    const tenant = this.tenantNow();
    return project.ownerId === caller.id && (tenant === null || project.tenant === tenant);
  }

  canConfigureTypes(_caller: AiCaller): boolean {
    return true;
  }

  visibility(caller: AiCaller): Visibility {
    return createVisibility({ ownerIds: [caller.id], tenant: this.tenantNow() });
  }
}

export const OWNER_ONLY: IAccessPolicy = new OwnerOnly();

export function allowed(
  policy: IAccessPolicy,
  caller: AiCaller,
  session: Session | null,
  action: SessionAction,
): boolean {
  switch (action) {
    case SessionAction.SearchMemory:
      return policy.canSearchMemory(caller);
    case SessionAction.SearchHistory:
      return policy.canSearchHistory(caller);
    case SessionAction.ReadFull:
      return policy.canReadFull(caller);
    case SessionAction.View:
      return session !== null && policy.canView(caller, session);
    case SessionAction.Run:
      return session !== null && policy.canRun(caller, session);
    case SessionAction.Admin:
      return session !== null && policy.canAdmin(caller, session);
  }
}

export type SessionDecisionEnvironment = {
  readonly access: IAccessPolicy;
  readonly uow: {
    readonly sessionProjects: { get(sessionId: string): Promise<{ readonly projectId: string } | null> };
    readonly projects: { get(tenant: string, projectId: string): Promise<{ readonly id: string; readonly ownerId: string | null } | null> };
    readonly projectPeople: { list(projectId: string): Promise<readonly { readonly person: string; readonly role: ProjectRole }[]> };
  };
};

async function membershipOf(env: Pick<SessionDecisionEnvironment, "uow">, caller: AiCaller, session: Session): Promise<SessionMembership | null> {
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

/** Session authorization, including project membership when the policy asks for it. */
export async function decideSession(env: SessionDecisionEnvironment, caller: AiCaller, session: Session, action: SessionAction): Promise<boolean> {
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

export function canAdminTenant(policy: IAccessPolicy, caller: AiCaller, tenant: string): boolean {
  const sees = policy.visibility(caller);
  return sees.everything && (sees.tenant === null || sees.tenant === tenant);
}

export function canConfigureTypes(policy: IAccessPolicy, caller: AiCaller): boolean {
  if (policy.canConfigureTypes !== undefined) {
    return policy.canConfigureTypes(caller);
  }
  const sees = policy.visibility(caller);
  return sees.everything && sees.tenant === null;
}

export function projectAllowed(policy: IAccessPolicy, caller: AiCaller, project: Project, action: ProjectAction): boolean {
  return policy.canProject !== undefined ? policy.canProject(caller, project, action) : project.ownerId === caller.id;
}

export function roleAllows(role: ProjectRole, action: ProjectAction): boolean {
  return role === ProjectRole.Viewer ? action === ProjectAction.View : true;
}

export function withProjectPeople(base: IAccessPolicy, people: readonly ProjectPerson[], tenant: string | null = null): IAccessPolicy {
  return {
    canView: (caller, session) => base.canView(caller, session),
    canRun: (caller, session) => base.canRun(caller, session),
    canAdmin: (caller, session) => base.canAdmin(caller, session),
    canSearchMemory: (caller) => base.canSearchMemory(caller),
    canSearchHistory: (caller) => base.canSearchHistory(caller),
    canReadFull: (caller) => base.canReadFull(caller),
    ...(base.canConfigureTypes === undefined ? {} : { canConfigureTypes: (caller: AiCaller) => base.canConfigureTypes?.(caller) ?? false }),
    canProject: (caller, project, action) => {
      if (projectAllowed(base, caller, project, action)) {
        return true;
      }
      if (tenant !== null && project.tenant !== tenant) {
        return false;
      }
      const row = people.find((one) => one.projectId === project.id && one.person === caller.id);
      return row !== undefined && roleAllows(row.role, action);
    },
    visibility: (caller) => base.visibility(caller),
  };
}

export function sessionRoleAllows(role: ProjectRole | null, action: SessionAction): boolean {
  if (role === null) {
    return false;
  }
  switch (action) {
    case SessionAction.View:
      return roleAllows(role, ProjectAction.View);
    case SessionAction.Run:
      return role !== ProjectRole.Viewer;
    case SessionAction.Admin:
      return role === ProjectRole.Owner;
    default:
      return false;
  }
}

export class ProjectTeam extends OwnerOnly {
  constructor(
    tenant: string | (() => string | null) | null = null,
    private readonly roles: (caller: AiCaller) => ReadonlyMap<string, ProjectRole> = () => new Map(),
  ) {
    super(tenant);
  }

  canViewIn(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean {
    return this.canView(caller, session) || this.byRole(session, membership, SessionAction.View);
  }

  canRunIn(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean {
    return this.canRun(caller, session) || this.byRole(session, membership, SessionAction.Run);
  }

  canAdminIn(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean {
    return this.canAdmin(caller, session) || this.byRole(session, membership, SessionAction.Admin);
  }

  private byRole(session: Session, membership: SessionMembership | null, action: SessionAction): boolean {
    const tenant = this.tenantOf();
    return membership !== null && (tenant === null || session.tenant === tenant) && sessionRoleAllows(membership.role, action);
  }

  override visibility(caller: AiCaller): Visibility {
    return createVisibility({ ownerIds: [caller.id], projects: this.roles(caller), tenant: this.tenantOf() });
  }
}
