
export const PROJECT_KINDS = ["folder", "coding"] as const;
export const LEGACY_PROJECT_AGENT = "orchestrator";
export const DEFAULT_PROJECT_AGENT = "assistant";

export function canonicalAgentId(id: string): string {
  return id === "agha" ? DEFAULT_PROJECT_AGENT : id;
}

export function agentDisplayName(id: string, name = id): string {
  return canonicalAgentId(id) === DEFAULT_PROJECT_AGENT ? "Assistant" : name;
}
export const PROJECT_REPO_SOURCES = ["linked", "cloned"] as const;
export const PROJECT_REPO_KINDS = ["git", "folder"] as const;
export const PROJECT_REPO_PROBES = ["git", "marker"] as const;
export const PROJECT_ROLES = ["owner", "editor", "viewer"] as const;
export const FORGE_IDS = ["github", "gitlab", "bitbucket"] as const;
