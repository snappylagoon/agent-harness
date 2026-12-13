import { newId } from "@agent-harness/core";
import { ProjectKind, ProjectRepoKind, ProjectRepoSource } from "@agent-harness/core";
import type { ForgeId, ProjectRepoProbe } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * A project: a named root folder that holds one or many repos (`projects`). `slug` is unique per tenant. `kind` is recomputed
 * from the repos (`coding` when one is git). `updatedAt` is the compare-and-set token of a write. No foreign key.
 */
export type Project = {
  id: string;
  tenant: string;
  ownerId: string | null;
  name: string;
  slug: string;
  kind: ProjectKind;
  rootPath: string;
  createdAt: Date;
  updatedAt: Date;
};

export function newProject(init: Init<Project, "tenant" | "name" | "slug" | "rootPath">): Project {
  const now = new Date();
  return { id: newId(), ownerId: null, kind: ProjectKind.Folder, createdAt: now, updatedAt: now, ...init };
}

/** One git remote of a repo, with the host, owner and repo read from its url when it parses (`forge` when the host is known). */
export type ProjectRepoRemote = {
  name: string;
  url: string;
  host: string | null;
  owner: string | null;
  repo: string | null;
  forge: ForgeId | null;
};

/** What probing a git repo found, stored as json beside the row. */
export type ProjectRepoDetected = {
  gitRoot: string;
  branch: string | null;
  defaultBranch: string | null;
  remotes: ProjectRepoRemote[];
  /** `marker` when git could not answer and the data was read from the `.git` files; a record without it is `git`. */
  probe?: ProjectRepoProbe;
  /** Why git could not answer (with `probe` `marker`). */
  warning?: string;
};

/** A repo of a project (`project_repos`): `name` is unique inside the project, `position` orders the list. */
export type ProjectRepo = {
  projectId: string;
  id: string;
  name: string;
  path: string;
  source: ProjectRepoSource;
  kind: ProjectRepoKind;
  position: number;
  detected: ProjectRepoDetected | null;
  createdAt: Date;
};

export function newProjectRepo(init: Init<ProjectRepo, "projectId" | "name" | "path">): ProjectRepo {
  return {
    id: newId(),
    source: ProjectRepoSource.Linked,
    kind: ProjectRepoKind.Git,
    position: 0,
    detected: null,
    createdAt: new Date(),
    ...init,
  };
}
