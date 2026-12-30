
import type { IProjectPersonRepository, IProjectRepository, ISessionProjectRepository, Project, ProjectPerson, ProjectRepo, SessionProject } from "@agent-harness/sessions";
import { EventType } from "@agent-harness/event-bus";
import type { SessionProjectChangedData } from "@agent-harness/event-bus";
import { ProjectEntity, ProjectPersonEntity, ProjectRepoEntity, SessionProjectEntity, ProjectRenameReceiptEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { MikroIssueRepository } from "./Issues";
import { emitEvent } from "./Emit";
import { renameProjectOnce } from "./ProjectRenames";

async function removeBinding(unit: MikroUnit, binding: SessionProject): Promise<void> {
  if ((await unit.delete(SessionProjectEntity, { sessionId: binding.sessionId, projectId: binding.projectId, workspace: binding.workspace })) > 0) {
    await emitEvent(unit, EventType.SessionProjectChanged, binding.sessionId, {
      session_id: binding.sessionId, project_id: null, previous_project_id: binding.projectId, workspace: null,
    } satisfies SessionProjectChangedData);
  }
}

async function projectOf(unit: MikroUnit, projectId: string): Promise<{ tenant: string; ownerId: string } | null> {
  return await unit.one<{ tenant: string; ownerId: string }>(ProjectEntity, { id: projectId });
}

async function emitProjectUpdated(unit: MikroUnit, projectId: string): Promise<void> {
  const project = await projectOf(unit, projectId);
  if (project !== null) await emitEvent(unit, EventType.ProjectUpdated, projectId, { project_id: projectId, tenant: project.tenant, owner_id: project.ownerId });
}

export class MikroProjectRepository implements IProjectRepository {
  constructor(private readonly unit: MikroUnit) {}

  async create(project: Project): Promise<void> {
    await this.unit.insert(ProjectEntity, project);
    await emitEvent(this.unit, EventType.ProjectCreated, project.id, { project_id: project.id, tenant: project.tenant, owner_id: project.ownerId });
  }

  async get(tenant: string, id: string, options?: { readonly lock?: boolean }): Promise<Project | null> {
    return await this.unit.one<Project>(ProjectEntity, { tenant, id }, options?.lock ? "update" : undefined);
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
    const changed = (await this.unit.race(ProjectEntity, { id, tenant, updatedAt: expectedUpdatedAt }, data)) > 0;
    if (changed) await emitEvent(this.unit, EventType.ProjectUpdated, id, { project_id: id, tenant, owner_id: project.ownerId });
    return changed;
  }

  renameOnce(...[project, caller, input]: Parameters<NonNullable<IProjectRepository["renameOnce"]>>) {
    return renameProjectOnce(this.unit, project, caller, input);
  }

  async remove(tenant: string, id: string): Promise<void> {
    const deleted = await this.get(tenant, id, { lock: true });
    if (deleted === null) {
      return;
    }
    await this.unit.delete(ProjectRepoEntity, { projectId: id });
    const memberships = new MikroSessionProjectRepository(this.unit);
    for (const binding of await memberships.listByProject(id)) {
      await removeBinding(this.unit, binding);
    }
    await this.unit.delete(ProjectPersonEntity, { projectId: id });
    await this.unit.delete(ProjectRenameReceiptEntity, { tenant, projectId: id });
    await new MikroIssueRepository(this.unit).removeByProject(tenant, id);
    if ((await this.unit.delete(ProjectEntity, { tenant, id })) > 0) {
      await emitEvent(this.unit, EventType.ProjectDeleted, id, { project_id: id, tenant, owner_id: deleted.ownerId });
    }
  }

  async addRepo(repo: ProjectRepo): Promise<void> {
    await this.unit.insert(ProjectRepoEntity, repo);
    await emitProjectUpdated(this.unit, repo.projectId);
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
    await emitProjectUpdated(this.unit, projectId);
  }

  async removeRepo(projectId: string, id: string): Promise<void> {
    if ((await this.unit.delete(ProjectRepoEntity, { projectId, id })) > 0) await emitProjectUpdated(this.unit, projectId);
  }
}

export class MikroSessionProjectRepository implements ISessionProjectRepository {
  constructor(private readonly unit: MikroUnit) {}

  async bind(binding: SessionProject): Promise<void> {
    const before = await this.get(binding.sessionId);
    if (before?.projectId === binding.projectId && before.workspace === binding.workspace) return;
    await this.unit.delete(SessionProjectEntity, { sessionId: binding.sessionId });
    await this.unit.insert(SessionProjectEntity, binding);
    await emitEvent(this.unit, EventType.SessionProjectChanged, binding.sessionId, {
      session_id: binding.sessionId, project_id: binding.projectId, previous_project_id: before?.projectId ?? null, workspace: binding.workspace,
    } satisfies SessionProjectChangedData);
  }

  async get(sessionId: string): Promise<SessionProject | null> {
    return await this.unit.one<SessionProject>(SessionProjectEntity, { sessionId });
  }

  async listByProject(projectId: string): Promise<readonly SessionProject[]> {
    const rows = await this.unit.rows<SessionProject>(SessionProjectEntity, { projectId });
    return rows.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  }

  async remove(sessionId: string): Promise<void> {
    const before = await this.get(sessionId);
    if (before !== null) await removeBinding(this.unit, before);
  }
}

export class MikroProjectPersonRepository implements IProjectPersonRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(person: ProjectPerson): Promise<void> {
    await this.unit.one(ProjectEntity, { id: person.projectId }, "update");
    const changed = await this.unit.update(ProjectPersonEntity, { projectId: person.projectId, person: person.person }, { role: person.role });
    if (changed === 0) {
      await this.unit.insert(ProjectPersonEntity, person);
    }
    await this.emit(person.projectId, person.person, person.role, changed === 0 ? "added" : "changed");
  }

  private async emit(projectId: string, personId: string, role: string | null, change: "added" | "changed" | "removed"): Promise<void> {
    const project = await projectOf(this.unit, projectId);
    if (project === null) return;
    await emitEvent(this.unit, EventType.ProjectPeopleChanged, projectId, { project_id: projectId, person_id: personId, role, change }, { tenant: project.tenant });
  }

  async list(projectId: string): Promise<readonly ProjectPerson[]> {
    const rows = await this.unit.rows<ProjectPerson>(ProjectPersonEntity, { projectId });
    return rows.sort((a, b) => a.person.localeCompare(b.person));
  }

  async remove(projectId: string, person: string): Promise<void> {
    await this.unit.one(ProjectEntity, { id: projectId }, "update");
    if ((await this.unit.delete(ProjectPersonEntity, { projectId, person })) > 0) await this.emit(projectId, person, null, "removed");
  }
}
