
export { DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT, agentDisplayName, canonicalAgentId } from "@agent-harness/protocol/wire";

export const PROJECT_ORCHESTRATOR_TITLE = "Orchestrator";

export const ProjectKind = { Folder: "folder", Coding: "coding" } as const;
export type ProjectKind = (typeof ProjectKind)[keyof typeof ProjectKind];

export const ProjectRepoSource = { Linked: "linked", Cloned: "cloned" } as const;
export type ProjectRepoSource = (typeof ProjectRepoSource)[keyof typeof ProjectRepoSource];

export const ProjectRepoKind = { Git: "git", Folder: "folder" } as const;
export type ProjectRepoKind = (typeof ProjectRepoKind)[keyof typeof ProjectRepoKind];

export const ProjectRepoProbe = { Git: "git", Marker: "marker" } as const;
export type ProjectRepoProbe = (typeof ProjectRepoProbe)[keyof typeof ProjectRepoProbe];

export const ProjectRole = { Owner: "owner", Editor: "editor", Viewer: "viewer" } as const;
export type ProjectRole = (typeof ProjectRole)[keyof typeof ProjectRole];
export const PROJECT_ROLES = Object.values(ProjectRole) as [ProjectRole, ...ProjectRole[]];

export const ForgeId = { Github: "github", Gitlab: "gitlab", Bitbucket: "bitbucket" } as const;
export type ForgeId = (typeof ForgeId)[keyof typeof ForgeId];

/** Every provider (code host or issue tracker). ForgeId stays the project-remote wire; this adds trackers. */
export const ProviderId = { ...ForgeId, Linear: "linear", Jira: "jira" } as const;
export type ProviderId = (typeof ProviderId)[keyof typeof ProviderId];

/** Capability keys a provider declares; the UI reads these instead of testing the provider id. */
export const PROVIDER_CAPABILITY_KEYS = ["checks", "reviewThreads", "stack", "resolveThread", "issueSearch", "issueComment", "issueTransition", "labels", "milestones"] as const;
export type ProviderCapabilityKey = (typeof PROVIDER_CAPABILITY_KEYS)[number];

export const RepoSource = ProjectRepoSource;
export type RepoSource = ProjectRepoSource;
export const RepoKind = ProjectRepoKind;
export type RepoKind = ProjectRepoKind;

export const PROJECTS_ENV = "AGENT_HARNESS_PROJECTS_DIR";
