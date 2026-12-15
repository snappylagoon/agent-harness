/**
 * Who may do what to a session: the `IAccessPolicy` port, and the owner-only policy that is the default.
 *
 * A session is one person's, until the platform says otherwise: a run is seen by a team, a triggered run has no person, an
 * administrator sees all of them. The package does not know which of those a deployment has, so the decision is a port the
 * platform fills (`SessionEnv.access`), asked in two ways that must agree:
 *
 * - **one session** (`canView`, `canRun`, `canAdmin`): asked by every operation that loads a session, with the action it is
 *   for. A caller the policy refuses gets *not found*, not *forbidden*, so a session's existence is not leaked;
 * - **many sessions** (`visibility`): the same decision as data (`Visibility`), which a listing puts in its query. A page
 *   is never filtered after it is read, so a listing never returns what `canView` refuses and never comes back short. A search of session history (`searchSessionHistory`)
 *   puts the same `Visibility` in its queries.
 *
 * A policy whose `visibility` shows what its `canView` refuses is a bug in the policy: check a platform's policy against
 * itself, as the tests of this package do for the shipped one.
 */

import { ProjectRole } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import type { Project } from "./records/Project";
import type { ProjectPerson } from "./records/ProjectPerson";
import type { Session } from "./records/Session";

/** What an operation does to a session: it is asked of the policy by name. */
export const SessionAction = {
  /** Read it: the session, its turns, messages, trace, settings, memory. */
  View: "view",
  /** Add to it: a turn, a cancel, a branch. */
  Run: "run",
  /** Change or remove it: its title, labels, settings, memory, or the session itself. */
  Admin: "admin",
  /**
   * Read the tenant's facts across sessions (`searchSessionMemory`): asked of the caller, with no one session; what is
   * found is then each type's `memory.visibility` and the search's audience.
   */
  SearchMemory: "search_memory",
  /**
   * Search the turns of the sessions the caller may view (`searchSessionHistory`: first and last messages, turn summaries):
   * asked of the caller, with no one session; what is found is then `visibility`, in the query.
   */
  SearchHistory: "search_history",
  /**
   * Read every message of a turn (`readSessionHistory` with the scope `turn_full`): asked of the caller, once the session is
   * viewable. Reading a turn's edges or its summary needs only that the session is viewable.
   */
  ReadFull: "read_full",
} as const;
export type SessionAction = (typeof SessionAction)[keyof typeof SessionAction];

/**
 * The sessions a caller may view, as data a query can hold: all of them, or those of these owners, or those carrying one of
 * these label values (`{ team: new Set(["payments", "risk"]) }`); the union of the three. Empty sees nothing.
 *
 * `tenant`, when given, bounds all three: only that client's sessions, whatever else is allowed. A service for many clients
 * gives every caller its connection's tenant; a deployment with one client, or a worker that serves them all, gives none.
 */
export type Visibility = {
  readonly everything: boolean;
  readonly ownerIds: ReadonlySet<string>;
  readonly labels: Readonly<Record<string, ReadonlySet<string>>>;
  /** The fourth axis: the sessions bound to these projects (`session_projects`), with the caller's role in each. Empty: none. */
  readonly projects: ReadonlyMap<string, ProjectRole>;
  readonly tenant: string | null;
};

/** The project a session is bound to and the caller's role in it (null: the caller is not in it); what `canViewIn` and `canRunIn` are given. */
export type SessionMembership = { readonly projectId: string; readonly role: ProjectRole | null };

export type VisibilityInit = {
  readonly everything?: boolean;
  readonly ownerIds?: Iterable<string>;
  readonly labels?: Readonly<Record<string, Iterable<string>>>;
  readonly projects?: Iterable<readonly [string, ProjectRole]>;
  readonly tenant?: string | null;
};

/** A `Visibility` (the Python `Visibility(...)` constructor): every field left out is "nothing". */
export function createVisibility(init: VisibilityInit = {}): Visibility {
  return {
    everything: init.everything ?? false,
    ownerIds: new Set(init.ownerIds ?? []),
    labels: Object.fromEntries(Object.entries(init.labels ?? {}).map(([key, values]) => [key, new Set(values)])),
    projects: new Map(init.projects ?? []),
    tenant: init.tenant ?? null,
  };
}

/** Whether this sees no session at all. */
export function visibilityNothing(visibility: Visibility): boolean {
  return (
    !visibility.everything &&
    visibility.ownerIds.size === 0 &&
    visibility.projects.size === 0 &&
    !Object.values(visibility.labels).some((values) => values.size > 0)
  );
}

/** The same decision for one session: what a policy built on `Visibility` answers `canView` with. */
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

/** What an operation does to a project: asked of the policy by name (`IAccessPolicy.canProject`). */
export const ProjectAction = {
  /** Read it: the project, its repos, its folder. */
  View: "view",
  /** Change or remove it, or its repos. */
  Admin: "admin",
} as const;
export type ProjectAction = (typeof ProjectAction)[keyof typeof ProjectAction];

export interface IAccessPolicy {
  canView(caller: AiCaller, session: Session): boolean;

  canRun(caller: AiCaller, session: Session): boolean;

  canAdmin(caller: AiCaller, session: Session): boolean;

  /**
   * The same decisions for a session bound to a project, given the caller's role there (`SessionMembership`). Optional: asked
   * instead of `canView` / `canRun` / `canAdmin` when the policy has them and the session is bound (`sessionAccess`); a policy
   * that leaves them out never sees the binding. A listing says the same through `Visibility.projects`.
   */
  canViewIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;

  canRunIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;

  canAdminIn?(caller: AiCaller, session: Session, membership: SessionMembership | null): boolean;

  /** Whether the caller may search the tenant's facts across sessions at all (`SessionAction.SearchMemory`). */
  canSearchMemory(caller: AiCaller): boolean;

  /** Whether the caller may search the turns of sessions at all (`SessionAction.SearchHistory`); each session is then `visibility`. */
  canSearchHistory(caller: AiCaller): boolean;

  /** Whether the caller may read whole turns of the sessions they may view (`SessionAction.ReadFull`, the scope `turn_full`). */
  canReadFull(caller: AiCaller): boolean;

  /**
   * Whether the caller may write the settings of a session type (`canConfigureTypes`: a type is shared by every tenant, so
   * this is above tenant admin). Optional: a policy that leaves it out lets the caller who sees every session of every tenant
   * (`visibility.everything`, bound to no tenant) do it.
   */
  canConfigureTypes?(caller: AiCaller): boolean;

  /**
   * Whether the caller may do `action` to a project (`ProjectAction`). Optional: a policy that leaves it out gives a project to its
   * owner (`project.ownerId`), as `OwnerOnly` does. A caller refused `View` gets *not found*; refused `Admin` only, *forbidden*.
   */
  canProject?(caller: AiCaller, project: Project, action: ProjectAction): boolean;

  /** What `canView` allows, as data: the sessions a listing may return to this caller. */
  visibility(caller: AiCaller): Visibility;
}

/**
 * The default: a session is its owner's, for every action. A service that triggered a run owns it the same way, by its id.
 */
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
    // What a search finds is still each type's `memory.visibility`, for the audience the host gives.
    return true;
  }

  canSearchHistory(): boolean {
    // What a search finds is the sessions the caller may view, joined in the query.
    return true;
  }

  canReadFull(): boolean {
    // Only of the sessions the caller may view, which the read checks.
    return true;
  }

  canProject(caller: AiCaller, project: Project): boolean {
    const tenant = this.tenantNow();
    return project.ownerId === caller.id && (tenant === null || project.tenant === tenant);
  }

  canConfigureTypes(_caller: AiCaller): boolean {
    // The default is one process with one owner: whoever calls is the deployment's owner. A server for many clients
    // gives a policy that answers this for its operators only.
    return true;
  }

  visibility(caller: AiCaller): Visibility {
    return createVisibility({ ownerIds: [caller.id], tenant: this.tenantNow() });
  }
}

export const OWNER_ONLY: IAccessPolicy = new OwnerOnly();

/** Whether `policy` lets `caller` do `action`; every action but `SearchMemory`, `SearchHistory` and `ReadFull` is about one `session`. */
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

/**
 * Whether `caller` may administer `tenant`'s memory as a whole (its tombstones, its vectors, an export of every fact): the policy
 * lets the caller view every session of the tenant (`visibility.everything`, bound to this tenant or to none).
 */
export function canAdminTenant(policy: IAccessPolicy, caller: AiCaller, tenant: string): boolean {
  const sees = policy.visibility(caller);
  return sees.everything && (sees.tenant === null || sees.tenant === tenant);
}

/** Whether `caller` may write the settings of a session type (`IAccessPolicy.canConfigureTypes`; the operator, not a tenant admin). */
export function canConfigureTypes(policy: IAccessPolicy, caller: AiCaller): boolean {
  if (policy.canConfigureTypes !== undefined) {
    return policy.canConfigureTypes(caller);
  }
  const sees = policy.visibility(caller);
  return sees.everything && sees.tenant === null;
}

/** Whether `policy` lets `caller` do `action` to `project`; a policy with no project check gives the project to its owner. */
export function projectAllowed(policy: IAccessPolicy, caller: AiCaller, project: Project, action: ProjectAction): boolean {
  return policy.canProject !== undefined ? policy.canProject(caller, project, action) : project.ownerId === caller.id;
}

/** Whether a role may do `action` to a project: a viewer only reads; an editor and the owner read and change. */
export function roleAllows(role: ProjectRole, action: ProjectAction): boolean {
  return role === ProjectRole.Viewer ? action === ProjectAction.View : true;
}

/**
 * `base` plus the people of one project: `canProject` is true when the base allows it, or when the caller is a listed person whose
 * role allows the action (and, given `tenant`, the project is of that tenant). With no rows it is the base. Every other check is the base's.
 * The check is synchronous, so the service reads the rows of the project and builds this for that decision.
 */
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

/**
 * What a project role may do to a session bound to that project: the one decision table (action x role). A viewer reads, an editor
 * reads and runs, the project owner does all; `null` (not in the project) nothing. Administering stays with the session's owner too.
 */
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

/**
 * Owner rules as `OwnerOnly`, plus project roles for a session bound to a project: a project viewer views, an editor views and runs,
 * the project owner does all. An unbound session stays its owner's. `roles` gives the projects the caller is a person of or owns
 * (the host reads them), which `visibility` lists; it is a function because a policy is synchronous.
 */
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
