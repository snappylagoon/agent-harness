/**
 * The mikro adapter's schema, part: projects, their repos, the sessions bound to them and their people. Tables of their own, so
 * `createSchema` adds them to an existing store (it adds tables, never columns). No foreign keys (the catalog is files; the
 * repository removes the rows of a project or a session). The people table is `project_people`, there is no team column.
 */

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

/** This group's entities, in the order `createSchema` may make them. */
export const PROJECTS_ENTITIES: readonly EntitySchema<any>[] = [ProjectEntity, ProjectRepoEntity, SessionProjectEntity, ProjectPersonEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const PROJECTS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  Project: { entity: ProjectEntity, fields: Object.keys(newProject({ tenant: "t", name: "n", slug: "s", rootPath: "/p" })) },
  ProjectRepo: { entity: ProjectRepoEntity, fields: Object.keys(newProjectRepo({ projectId: "p", name: "n", path: "/p" })) },
  SessionProject: { entity: SessionProjectEntity, fields: Object.keys(newSessionProject({ sessionId: "s", projectId: "p" })) },
  ProjectPerson: { entity: ProjectPersonEntity, fields: Object.keys(newProjectPerson({ projectId: "p", person: "a" })) },
};
