import { isAgentError } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";

// The pure part of the Projects tab of the settings: the words for a project's kind, a repo's kind and a remote's forge, and the lines a repo shows.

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

/** The recognized forge's name, or an empty string for a host that is not one. */
export const forgeName = (forge: Remote["forge"]): string => (forge === null ? "" : FORGE_LABEL[forge]);

/** `branch main (default main)`, `branch main` when it is the default, `detached` with no branch; null for a plain folder. A repo read from its `.git` files (git could not run) says why. */
export function branchLine(repo: RepoView): string | null {
  const detected = repo.detected;
  if (detected === null) {
    return null;
  }
  const other = detected.defaultBranch !== null && detected.branch !== null && detected.defaultBranch !== detected.branch;
  const line = detected.branch === null ? "detached" : other ? `branch ${detected.branch} (default ${detected.defaultBranch})` : `branch ${detected.branch}`;
  return detected.probe === "marker" ? `${line}, read from the .git files${detected.warning === undefined ? "" : ` (${detected.warning})`}` : line;
}

/** `origin  github.com/owner/repo  GitHub`: the name, the parsed address (the raw url when it did not parse) and the forge when recognized. */
export function remoteLine(remote: Remote): string {
  const address = remote.host !== null && remote.owner !== null && remote.repo !== null ? `${remote.host}/${remote.owner}/${remote.repo}` : remote.url;
  return [remote.name, address, forgeName(remote.forge)].filter((part) => part !== "").join("  ");
}

/** The project's folder name: the last part of its root path. */
export function projectFolderName(project: Pick<ProjectView, "rootPath">): string {
  const parts = project.rootPath.split(/[\\/]/).filter((part) => part !== "");
  return parts[parts.length - 1] ?? project.rootPath;
}

/** A host with no project store answers 501: the Projects tab and the sidebar's Projects segment say so. */
export const projectsNotConfigured = (error: unknown): boolean => isAgentError(error) && error.status === 501;

/** What a host with no project store is told (the engine has no data folder). */
export const NO_PROJECT_STORE = "This engine keeps no projects: start it with a data folder (AGENT_HARNESS_DATA_DIR).";

export type ProjectRole = MethodResult<"projects.people.add">["role"];
/** The roles a person can hold on a project, with the words for them. The owner is implicit: it is not listed and cannot be given. */
export const ROLE_LABEL: Readonly<Record<ProjectRole, string>> = { owner: "Owner", editor: "Editor", viewer: "Viewer" };
export const GRANTABLE_ROLES: readonly ProjectRole[] = ["viewer", "editor"];
