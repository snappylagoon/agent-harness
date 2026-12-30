import type { AiCaller } from "@agent-harness/core";
import type { Project, ProjectPerson, ProjectRepo, SessionProject } from "../records";

export type RenameProjectInput = {
  readonly operationId: string;
  readonly expectedUpdatedAt: Date;
  readonly name: string;
};
export type ProjectRenameReceipt = {
  readonly projectId: string;
  readonly operationId: string;
  readonly name: string;
  readonly updatedAt: Date;
  readonly eventId: string;
};

export interface IProjectRepository {
  create(project: Project): Promise<void>;
  get(tenant: string, id: string, options?: { readonly lock?: boolean }): Promise<Project | null>;
  getBySlug(tenant: string, slug: string): Promise<Project | null>;
  list(tenant: string, ownerId?: string): Promise<readonly Project[]>;
  update(project: Project, expectedUpdatedAt: Date): Promise<boolean>;
  /** Optional driver capability. Caller must hold the project lock and authorize in this unit. */
  renameOnce?(project: Project, caller: AiCaller, input: RenameProjectInput): Promise<ProjectRenameReceipt>;
  remove(tenant: string, id: string): Promise<void>;

  addRepo(repo: ProjectRepo): Promise<void>;
  listRepos(projectId: string): Promise<readonly ProjectRepo[]>;
  getRepo(projectId: string, id: string): Promise<ProjectRepo | null>;
  updateRepo(repo: ProjectRepo): Promise<void>;
  removeRepo(projectId: string, id: string): Promise<void>;
}

export interface ISessionProjectRepository {
  bind(binding: SessionProject): Promise<void>;
  get(sessionId: string): Promise<SessionProject | null>;
  listByProject(projectId: string): Promise<readonly SessionProject[]>;
  remove(sessionId: string): Promise<void>;
}

export interface IProjectPersonRepository {
  add(person: ProjectPerson): Promise<void>;
  list(projectId: string): Promise<readonly ProjectPerson[]>;
  remove(projectId: string, person: string): Promise<void>;
}
