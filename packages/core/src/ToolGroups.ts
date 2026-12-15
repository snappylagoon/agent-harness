/**
 * Tool groups (docs/TOOL_GROUPS.md): the wire words in one place. A group is a name, a description and members (tool names or
 * fnmatch patterns over them), resolved against the live registry. Derived groups are made by the host from the registry and
 * carry a prefixed id; custom groups are a person's, with an id that is a slug of the name.
 */

/** Where a group comes from. */
export const ToolGroupKind = { Derived: "derived", Custom: "custom" } as const;
export type ToolGroupKind = (typeof ToolGroupKind)[keyof typeof ToolGroupKind];

/** The prefixes of derived ids: a custom id never has one, so the two cannot clash. */
export const ToolGroupPrefix = { Plugin: "plugin:", Mcp: "mcp:", Access: "access:" } as const;
export type ToolGroupPrefix = (typeof ToolGroupPrefix)[keyof typeof ToolGroupPrefix];

/** The two derived groups by `access`. */
export const ToolGroupAccessId = { Read: "access:read", Write: "access:write" } as const;
export type ToolGroupAccessId = (typeof ToolGroupAccessId)[keyof typeof ToolGroupAccessId];

/** The codes the group methods refuse with (each a row of the protocol's error table). */
export const ToolGroupErrorCode = {
  NotFound: "tool_group_not_found",
  Derived: "tool_group_derived",
  NameTaken: "tool_group_name_taken",
} as const;
export type ToolGroupErrorCode = (typeof ToolGroupErrorCode)[keyof typeof ToolGroupErrorCode];

/** Whether an id is one the host derives (it starts with a derived prefix). */
export function isDerivedToolGroupId(id: string): boolean {
  return Object.values(ToolGroupPrefix).some((prefix) => id.startsWith(prefix));
}

/** The id of a custom group: its name, lower case, runs of other characters made one `-`. Empty when the name has no letter or digit. */
export function toolGroupSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}
