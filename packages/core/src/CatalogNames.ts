/**
 * The names of the catalog tools, spelled once (docs/specs/LAZY_CATALOG_PLAN.md). Any other file imports them; do not write
 * the literal. The tools are always on: the model uses them to look things up and to load what a request needs.
 */
export const CATALOG_TOOLS = {
  /** Loads tools of an on-demand MCP server (or plugin) into the session's loaded set. */
  LoadTools: "load_tools",
  /** Lists and searches skills: name, description, resource counts, loaded. */
  ListSkills: "list_skills",
  /** Lists MCP servers, or one server's tools, with no schemas. */
  ListMcps: "list_mcps",
  /** Lists a skill's resources, or reads one (reference, asset, script), loaded or not. */
  SkillResource: "skill_resource",
} as const;
export type CatalogToolName = (typeof CATALOG_TOOLS)[keyof typeof CATALOG_TOOLS];

/** How an MCP server's tools reach the model: `always` sends them every request, `on_demand` only after `load_tools`. */
export const MCP_LOADING = { Always: "always", OnDemand: "on_demand" } as const;
export type McpLoading = (typeof MCP_LOADING)[keyof typeof MCP_LOADING];

/** The kind of a skill resource, from the first path segment of the file (`references/`, `assets/`, `scripts/`). */
export const SKILL_RESOURCE_KINDS = { Reference: "reference", Asset: "asset", Script: "script", Other: "other" } as const;
export type SkillResourceKind = (typeof SKILL_RESOURCE_KINDS)[keyof typeof SKILL_RESOURCE_KINDS];

/** The per-request check of the catalog (`op_catalog_select`): `always` runs it on every turn with something unloaded, `off` leaves loading to the model. */
export const CATALOG_CHECK = { Always: "always", Off: "off" } as const;
export type CatalogCheckMode = (typeof CATALOG_CHECK)[keyof typeof CATALOG_CHECK];
