/**
 * The closed vocabularies of the projects base (docs/specs/PROJECTS_AND_FORGES_PLAN.md), spelled once. The wire value is the
 * string; producers and readers import the table instead of writing the literal.
 */

/** The shipped catalogue agent used for project coordination. */
export { DEFAULT_PROJECT_AGENT } from "@agent-harness/protocol";

/** The name a project's Orchestrator session starts with. It is a placeholder, not a person's title: the first title a run makes replaces it. */
export const PROJECT_ORCHESTRATOR_TITLE = "Orchestrator";

/** What a project holds: a plain folder, or a folder with at least one git repository. Recomputed from the repos. */
export const ProjectKind = { Folder: "folder", Coding: "coding" } as const;
export type ProjectKind = (typeof ProjectKind)[keyof typeof ProjectKind];

/** How a repo came to be in the project: an existing folder linked in place, or a clone made under the projects base. */
export const ProjectRepoSource = { Linked: "linked", Cloned: "cloned" } as const;
export type ProjectRepoSource = (typeof ProjectRepoSource)[keyof typeof ProjectRepoSource];

/** What a repo path is: a git working tree, or a plain folder. */
export const ProjectRepoKind = { Git: "git", Folder: "folder" } as const;
export type ProjectRepoKind = (typeof ProjectRepoKind)[keyof typeof ProjectRepoKind];

/** How a repo was recognised: `git` (the git executable answered) or `marker` (git could not answer; read from the `.git` files). */
export const ProjectRepoProbe = { Git: "git", Marker: "marker" } as const;
export type ProjectRepoProbe = (typeof ProjectRepoProbe)[keyof typeof ProjectRepoProbe];

/** What a person may do on a project: the owner and an editor read and change it, a viewer only reads. */
export const ProjectRole = { Owner: "owner", Editor: "editor", Viewer: "viewer" } as const;
export type ProjectRole = (typeof ProjectRole)[keyof typeof ProjectRole];
export const PROJECT_ROLES = Object.values(ProjectRole) as [ProjectRole, ...ProjectRole[]];

/** The forges a remote url can be recognised as. */
export const ForgeId = { Github: "github", Gitlab: "gitlab", Bitbucket: "bitbucket" } as const;
export type ForgeId = (typeof ForgeId)[keyof typeof ForgeId];

/** Short names for the repo vocabularies, used by the detection code. */
export const RepoSource = ProjectRepoSource;
export type RepoSource = ProjectRepoSource;
export const RepoKind = ProjectRepoKind;
export type RepoKind = ProjectRepoKind;

/** The environment variable that names the projects base: the folder each project's own folder is made in. */
export const PROJECTS_ENV = "AGENT_HARNESS_PROJECTS_DIR";
