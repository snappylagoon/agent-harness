/**
 * The vocabularies of the projects base on the wire. The contract is browser-safe and imports no other package (the core imports it), so the
 * values are spelled here and `tests/protocol/Projects.test.ts` keeps them equal to the core's tables (`core/src/Projects.ts`).
 */

export const PROJECT_KINDS = ["folder", "coding"] as const;
export const DEFAULT_PROJECT_AGENT = "orchestrator";
export const PROJECT_REPO_SOURCES = ["linked", "cloned"] as const;
export const PROJECT_REPO_KINDS = ["git", "folder"] as const;
export const PROJECT_REPO_PROBES = ["git", "marker"] as const;
export const PROJECT_ROLES = ["owner", "editor", "viewer"] as const;
export const FORGE_IDS = ["github", "gitlab", "bitbucket"] as const;
