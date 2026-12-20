import { isAgentError } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";


export type ProjectView = MethodResult<"projects.list">["items"][number];
export type ProjectKind = ProjectView["kind"];
export type ProjectDetailView = MethodResult<"projects.get">;
export type RepoView = ProjectDetailView["repos"][number];
export type RepoKind = RepoView["kind"];
export type Remote = NonNullable<RepoView["detected"]>["remotes"][number];
export type Forge = NonNullable<Remote["forge"]>;

export const KIND_LABEL: Readonly<Record<ProjectKind, string>> = { folder: "Folder", coding: "Coding" };
export const REPO_KIND_LABEL: Readonly<Record<RepoKind, string>> = { git: "Git repo", folder: "Folder" };
export const FORGE_LABEL: Readonly<Record<Forge, string>> = { github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket" };

export const forgeName = (forge: Remote["forge"]): string => (forge === null ? "" : FORGE_LABEL[forge]);

export function branchLine(repo: RepoView): string | null {
  const detected = repo.detected;
  if (detected === null) {
    return null;
  }
  const other = detected.defaultBranch !== null && detected.branch !== null && detected.defaultBranch !== detected.branch;
  const line = detected.branch === null ? "detached" : other ? `branch ${detected.branch} (default ${detected.defaultBranch})` : `branch ${detected.branch}`;
  return detected.probe === "marker" ? `${line}, read from the .git files${detected.warning === undefined ? "" : ` (${detected.warning})`}` : line;
}

export function remoteLine(remote: Remote): string {
  const address = remote.host !== null && remote.owner !== null && remote.repo !== null ? `${remote.host}/${remote.owner}/${remote.repo}` : remote.url;
  return [remote.name, address, forgeName(remote.forge)].filter((part) => part !== "").join("  ");
}

export function projectFolderName(project: Pick<ProjectView, "rootPath">): string {
  const parts = project.rootPath.split(/[\\/]/).filter((part) => part !== "");
  return parts[parts.length - 1] ?? project.rootPath;
}

export const projectsNotConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

export const NO_PROJECT_STORE = "This engine keeps no projects: start it with a data folder (AGENT_HARNESS_DATA_DIR).";

export type ProjectRole = MethodResult<"projects.people.add">["role"];
export const ROLE_LABEL: Readonly<Record<ProjectRole, string>> = { owner: "Owner", editor: "Editor", viewer: "Viewer" };
export const GRANTABLE_ROLES: readonly ProjectRole[] = ["viewer", "editor"];
