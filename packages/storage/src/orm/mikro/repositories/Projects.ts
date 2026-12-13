/** `MikroProjectRepository`, `MikroSessionProjectRepository`, `MikroProjectPersonRepository`: the projects ports over MikroORM. */

import type { IProjectPersonRepository, IProjectRepository, ISessionProjectRepository, Project, ProjectPerson, ProjectRepo, SessionProject } from "@agent-harness/sessions";
import { ProjectEntity, ProjectPersonEntity, ProjectRepoEntity, SessionProjectEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { MikroIssueRepository } from "./Issues";

export class MikroProjectRepository implements IProjectRepository {
  constructor(private readonly unit: MikroUnit) {}

  async create(project: Project): Promise<void> {
    await this.unit.insert(ProjectEntity, project);
  }

  async get(tenant: string, id: string): Promise<Project | null> {
    return await this.unit.one<Project>(ProjectEntity, { tenant, id });
  }

  async getBySlug(tenant: string, slug: string): Promise<Project | null> {
    return await this.unit.one<Project>(ProjectEntity, { tenant, slug });
  }

  async list(tenant: string, ownerId?: string): Promise<readonly Project[]> {
    const rows = await this.unit.rows<Project>(ProjectEntity, ownerId === undefined ? { tenant } : { tenant, ownerId });
    return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  }

  async update(project: Project, expectedUpdatedAt: Date): Promise<boolean> {
    const { id, tenant, ...data } = project;
    return (await this.unit.race(ProjectEntity, { id, tenant, updatedAt: expectedUpdatedAt }, data)) > 0;
  }

  async remove(tenant: string, id: string): Promise<void> {
    if ((await this.get(tenant, id)) === null) {
      return;
    }
    await this.unit.delete(ProjectRepoEntity, { projectId: id });
    await this.unit.delete(SessionProjectEntity, { projectId: id });
    await this.unit.delete(ProjectPersonEntity, { projectId: id });
    await new MikroIssueRepository(this.unit).removeByProject(tenant, id);
    await this.unit.delete(ProjectEntity, { tenant, id });
  }

  async addRepo(repo: ProjectRepo): Promise<void> {
    await this.unit.insert(ProjectRepoEntity, repo);
  }

  async listRepos(projectId: string): Promise<readonly ProjectRepo[]> {
    return await this.unit.rows<ProjectRepo>(ProjectRepoEntity, { projectId }, { orderBy: { position: "asc", createdAt: "asc", id: "asc" } });
  }

  async getRepo(projectId: string, id: string): Promise<ProjectRepo | null> {
    return await this.unit.one<ProjectRepo>(ProjectRepoEntity, { projectId, id });
  }

  async updateRepo(repo: ProjectRepo): Promise<void> {
    const { id, projectId, ...data } = repo;
    await this.unit.update(ProjectRepoEntity, { id, projectId }, data);
  }

  async removeRepo(projectId: string, id: string): Promise<void> {
    await this.unit.delete(ProjectRepoEntity, { projectId, id });
  }
}

export class MikroSessionProjectRepository implements ISessionProjectRepository {
  constructor(private readonly unit: MikroUnit) {}

  async bind(binding: SessionProject): Promise<void> {
    await this.unit.delete(SessionProjectEntity, { sessionId: binding.sessionId });
    await this.unit.insert(SessionProjectEntity, binding);
  }

  async get(sessionId: string): Promise<SessionProject | null> {
    return await this.unit.one<SessionProject>(SessionProjectEntity, { sessionId });
  }

  async listByProject(projectId: string): Promise<readonly SessionProject[]> {
    const rows = await this.unit.rows<SessionProject>(SessionProjectEntity, { projectId });
    return rows.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  }

  async remove(sessionId: string): Promise<void> {
    await this.unit.delete(SessionProjectEntity, { sessionId });
  }
}

export class MikroProjectPersonRepository implements IProjectPersonRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(person: ProjectPerson): Promise<void> {
    const changed = await this.unit.update(ProjectPersonEntity, { projectId: person.projectId, person: person.person }, { role: person.role });
    if (changed === 0) {
      await this.unit.insert(ProjectPersonEntity, person);
    }
  }

  async list(projectId: string): Promise<readonly ProjectPerson[]> {
    const rows = await this.unit.rows<ProjectPerson>(ProjectPersonEntity, { projectId });
    return rows.sort((a, b) => a.person.localeCompare(b.person));
  }

  async remove(projectId: string, person: string): Promise<void> {
    await this.unit.delete(ProjectPersonEntity, { projectId, person });
  }
}
