import { newId } from "@agent-harness/core";
import { ProjectKind, ProjectRepoKind, ProjectRepoSource } from "@agent-harness/core";
import type { ForgeId, ProjectRepoProbe } from "@agent-harness/core";
import type { Init } from "./Init";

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

export type ProjectRepoRemote = {
  name: string;
  url: string;
  host: string | null;
  owner: string | null;
  repo: string | null;
  forge: ForgeId | null;
};

export type ProjectRepoDetected = {
  gitRoot: string;
  branch: string | null;
  defaultBranch: string | null;
  remotes: ProjectRepoRemote[];
  probe?: ProjectRepoProbe;
  warning?: string;
};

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
