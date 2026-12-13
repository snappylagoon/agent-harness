import type { Project, ProjectPerson, ProjectRepo, SessionProject } from "../records";

/**
 * `IProjectRepository`: projects and their repos (`records/Project.ts`). Unique: `(tenant, slug)` of a project and
 * `(projectId, name)` of a repo; a violation raises the database's unique error, the service maps it.
 */
export interface IProjectRepository {
  create(project: Project): Promise<void>;
  /** `lock` orders project workspace setup with deletion until the caller's transaction ends. */
  get(tenant: string, id: string, options?: { readonly lock?: boolean }): Promise<Project | null>;
  getBySlug(tenant: string, slug: string): Promise<Project | null>;
  /** The tenant's projects, oldest first; `ownerId` keeps only those the person owns. */
  list(tenant: string, ownerId?: string): Promise<readonly Project[]>;
  /** Write the project when its stored `updatedAt` is still `expectedUpdatedAt`; false (nothing written) on a stale write. */
  update(project: Project, expectedUpdatedAt: Date): Promise<boolean>;
  /** Remove the project, its repos, bindings and people. */
  remove(tenant: string, id: string): Promise<void>;

  addRepo(repo: ProjectRepo): Promise<void>;
  /** The repos of the project in `position` order. */
  listRepos(projectId: string): Promise<readonly ProjectRepo[]>;
  getRepo(projectId: string, id: string): Promise<ProjectRepo | null>;
  updateRepo(repo: ProjectRepo): Promise<void>;
  removeRepo(projectId: string, id: string): Promise<void>;
}

/** `ISessionProjectRepository`: which project a session works in (`records/SessionProject.ts`). */
export interface ISessionProjectRepository {
  /** Bind the session to the project, replacing an earlier binding of the session. */
  bind(binding: SessionProject): Promise<void>;
  get(sessionId: string): Promise<SessionProject | null>;
  listByProject(projectId: string): Promise<readonly SessionProject[]>;
  remove(sessionId: string): Promise<void>;
}

/** `IProjectPersonRepository`: the people of a project (`records/ProjectPerson.ts`). */
export interface IProjectPersonRepository {
  /** Add the person, or change their role when already in. */
  add(person: ProjectPerson): Promise<void>;
  list(projectId: string): Promise<readonly ProjectPerson[]>;
  remove(projectId: string, person: string): Promise<void>;
}
