
import type { EntitySchema } from "@mikro-orm/core";

import { newProject, newProjectPerson, newProjectRepo, newSessionProject } from "@agent-harness/sessions";
import { type RecordEntity, epoch, integer, json, nullableText, table, text, uniqueIndex } from "./Columns";

export const ProjectEntity: EntitySchema<any> = table(
  "Project",
  "projects",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    ownerId: nullableText("owner_id"),
    name: text("name"),
    slug: text("slug"),
    kind: text("kind"),
    rootPath: text("root_path"),
    createdAt: epoch("created_at", { nullable: false }),
    updatedAt: epoch("updated_at", { nullable: false }),
  },
  { uniques: [uniqueIndex("ux_projects_tenant_slug", ["tenant", "slug"])] },
);

export const ProjectRepoEntity: EntitySchema<any> = table(
  "ProjectRepo",
  "project_repos",
  {
    id: text("id", { primary: true }),
    projectId: text("project_id"),
    name: text("name"),
    path: text("path"),
    source: text("source"),
    kind: text("kind"),
    position: integer("position"),
    detected: json("detected", { nullable: true }),
    createdAt: epoch("created_at", { nullable: false }),
  },
  { uniques: [uniqueIndex("ux_project_repos_project_name", ["projectId", "name"])] },
);

export const SessionProjectEntity: EntitySchema<any> = table(
  "SessionProject",
  "session_projects",
  {
    sessionId: text("session_id", { primary: true }),
    projectId: text("project_id"),
    workspace: nullableText("workspace"),
  },
  { indexes: [{ name: "ix_session_projects_project", properties: ["projectId"] }] },
);

export const ProjectPersonEntity: EntitySchema<any> = table("ProjectPerson", "project_people", {
  projectId: text("project_id", { primary: true }),
  person: text("person", { primary: true }),
  role: text("role"),
});

/** Additive table: existing provider schema setup creates it without changing historical migrations. */
export const ProjectRenameReceiptEntity: EntitySchema<any> = table("ProjectRenameReceipt", "project_rename_receipts", {
  tenant: text("tenant", { primary: true }),
  projectId: text("project_id", { primary: true }),
  actorId: text("actor_id", { primary: true }),
  actorKind: text("actor_kind", { primary: true }),
  operationId: text("operation_id", { primary: true }),
  fingerprint: text("fingerprint"),
  name: text("name"),
  updatedAt: epoch("updated_at", { nullable: false }),
  createdAt: epoch("created_at", { nullable: false }),
  eventId: text("event_id"),
});

export const PROJECTS_ENTITIES: readonly EntitySchema<any>[] = [ProjectEntity, ProjectRepoEntity, SessionProjectEntity, ProjectPersonEntity, ProjectRenameReceiptEntity];

export const PROJECTS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  Project: { entity: ProjectEntity, fields: Object.keys(newProject({ tenant: "t", name: "n", slug: "s", rootPath: "/p" })) },
  ProjectRepo: { entity: ProjectRepoEntity, fields: Object.keys(newProjectRepo({ projectId: "p", name: "n", path: "/p" })) },
  SessionProject: { entity: SessionProjectEntity, fields: Object.keys(newSessionProject({ sessionId: "s", projectId: "p" })) },
  ProjectPerson: { entity: ProjectPersonEntity, fields: Object.keys(newProjectPerson({ projectId: "p", person: "a" })) },
};
