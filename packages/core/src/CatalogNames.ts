export const CATALOG_TOOLS = {
  LoadTools: "load_tools",
  ListMcps: "list_mcps",
  CallLoadedTool: "call_loaded_tool",
} as const;
export type CatalogToolName = (typeof CATALOG_TOOLS)[keyof typeof CATALOG_TOOLS];

export const MCP_LOADING = { Always: "always", OnDemand: "on_demand" } as const;
export type McpLoading = (typeof MCP_LOADING)[keyof typeof MCP_LOADING];

export const SKILL_RESOURCE_KINDS = { Reference: "reference", Asset: "asset", Script: "script", Other: "other" } as const;
export type SkillResourceKind = (typeof SKILL_RESOURCE_KINDS)[keyof typeof SKILL_RESOURCE_KINDS];

export const CATALOG_CHECK = { Always: "always", Off: "off" } as const;
export type CatalogCheckMode = (typeof CATALOG_CHECK)[keyof typeof CATALOG_CHECK];
