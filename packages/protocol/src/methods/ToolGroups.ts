import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";
import { Count, Id } from "../wire/Primitives";

const str = z.string();

/** `derived` (made by the host from the registry) or `custom` (a person's): `ToolGroupKind` in `packages/core`, which the contract mirrors. */
const ToolGroupKindWire = z.enum(["derived", "custom"]);

const ToolGroupView = z.object({
  id: str.meta({ description: "A custom group's id is a slug of its name; a derived one starts with `plugin:`, `mcp:` or `access:`" }),
  name: str,
  description: str,
  kind: ToolGroupKindWire,
  members: z.array(str).meta({ description: "As written: tool names and shell patterns over tool names (`browser_*`); for a derived group, its tools' names" }),
  member_count: Count.meta({ description: "How many tools the members resolve to now; a name that is not mounted and a pattern that matches nothing add none" }),
  enabled_count: Count.meta({ description: "How many of those are enabled: in the session when `session_id` is given, else all of them" }),
  tokens: Count.meta({ description: "A rough count of the tokens the resolved tools' definitions add to every request" }),
  tools: z.array(str).meta({ description: "The resolved tool names, in the registry's order" }),
});

export const toolGroups = methodsOf([
  defineMethod({
    method: "tool_groups.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/tool-groups`, status: 200 },
    summary: "The tool groups, derived (a plugin, an MCP server, read, write) and custom, each resolved against the tools mounted now",
    params: z.strictObject({ session_id: Id.optional().meta({ description: "With a session: `enabled_count` is for that session's tool list; the caller needs to view it" }) }),
    result: page(ToolGroupView),
    errors: ["session_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "tool_groups.put",
    transport: "rest",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/tool-groups`, status: 200 },
    summary: "Create or replace one custom group (host-wide). Its id is the slug of its name unless `group_id` names the group to replace, which is how a rename keeps the id",
    params: z.strictObject({
      group_id: str.min(1).optional().meta({ description: "The group to replace; never a derived id. Left out, the id is the slug of `name`" }),
      name: str.min(1).max(80).meta({ description: "Unique among the groups" }),
      description: str.max(300).default(""),
      members: z.array(str.min(1).max(200)).max(500).meta({ description: "Tool names and shell patterns over tool names; resolved against the registry on every read" }),
    }),
    result: z.object({ group: ToolGroupView }),
    errors: ["tool_group_derived", "tool_group_name_taken", "invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "tool_groups.delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/tool-groups/{group_id}`, status: 200 },
    summary: "Remove one custom group; the tools it named are untouched",
    params: z.strictObject({ group_id: Id }),
    result: z.object({ removed: z.boolean() }),
    errors: ["tool_group_not_found", "tool_group_derived"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
