/**
 * The host's tool group methods (docs/TOOL_GROUPS.md): `tool_groups.list`, `put` and `delete`. A group is a name, a description and
 * members (tool names or fnmatch patterns), resolved against the live registry on every call and never copied. The derived groups
 * (one per plugin, one per MCP server, `access:read` and `access:write`) are built here from the registry and are not stored; the
 * custom ones are rows of `tool_groups`, host-wide. `deriveToolGroups` and `resolveGroupMembers` are pure.
 */

import { ToolGroupErrorCode, ToolGroupKind, isDerivedToolGroupId, toolGroupSlug } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { newToolGroup } from "@agent-harness/sessions";
import type { ToolGroupRecord } from "@agent-harness/sessions";
import { SessionConflict, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { listTools } from "./Commands";
import type { ToolListed } from "./Commands";
import { deriveToolGroups, resolveGroupMembers } from "./ToolGroupResolve";
import type { ToolGroupDefinition } from "./ToolGroupResolve";

/** Most members a custom group holds, and the longest member (a name or a pattern). */
export const TOOL_GROUP_MAX_MEMBERS = 500;
export const TOOL_GROUP_MAX_MEMBER_LENGTH = 200;
const MAX_NAME = 80;
const MAX_DESCRIPTION = 300;

export { deriveToolGroups, resolveGroupMembers } from "./ToolGroupResolve";
export type { GroupedTool, ToolGroupDefinition } from "./ToolGroupResolve";

export type ToolGroupListed = ToolGroupDefinition & {
  /** How many tools the members resolve to now (a name that is not mounted, or a pattern that matches nothing, adds none). */
  readonly memberCount: number;
  /** How many of them are enabled (in the session when one is named, else all of them). */
  readonly enabledCount: number;
  /** The tokens the resolved tools' definitions add to every request. */
  readonly tokens: number;
  /** The resolved tool names, in the registry's order. */
  readonly tools: readonly string[];
};

/** A definition resolved against the tools: counts, tokens and names. */
export function resolveToolGroup(group: ToolGroupDefinition, tools: readonly ToolListed[]): ToolGroupListed {
  const names = new Set(resolveGroupMembers(group.members, tools.map((tool) => tool.name)));
  const resolved = tools.filter((tool) => names.has(tool.name));
  return {
    ...group,
    memberCount: resolved.length,
    enabledCount: resolved.filter((tool) => tool.enabled).length,
    tokens: resolved.reduce((sum, tool) => sum + tool.tokens, 0),
    tools: resolved.map((tool) => tool.name),
  };
}

const customOf = (row: ToolGroupRecord): ToolGroupDefinition => ({ id: row.id, name: row.name, description: row.description, kind: ToolGroupKind.Custom, members: row.members });

/** `tool_groups.list`: the derived groups, then the custom ones by name; each resolved now. */
export async function listToolGroups(host: IHost, input: { readonly caller: AiCaller; readonly sessionId?: string | null }): Promise<{ readonly items: readonly ToolGroupListed[] }> {
  const { items: tools } = await listTools(host, input);
  const rows = await host.withEnv((env) => env.uow.toolGroups.list());
  return { items: [...deriveToolGroups(tools), ...rows.map(customOf)].map((group) => resolveToolGroup(group, tools)) };
}

export type PutToolGroupInput = {
  readonly caller: AiCaller;
  /** The group to replace (its id); left out, the id is the slug of the name. A derived id is refused. */
  readonly groupId?: string;
  readonly name: string;
  readonly description?: string;
  readonly members: readonly string[];
};

/** `tool_groups.put`: create or replace one custom group. */
export async function putToolGroup(host: IHost, input: PutToolGroupInput): Promise<{ readonly group: ToolGroupListed }> {
  const name = input.name.trim();
  const id = input.groupId ?? toolGroupSlug(name);
  if (isDerivedToolGroupId(id)) {
    throw new SessionRefused(ToolGroupErrorCode.Derived, `'${id}' is a group the host derives from the registry; it cannot be written`);
  }
  if (name === "" || name.length > MAX_NAME || id === "") {
    throw new SessionRefused("invalid_input", `a group needs a name of 1 to ${MAX_NAME} characters with a letter or a digit`);
  }
  const description = input.description ?? "";
  if (description.length > MAX_DESCRIPTION) {
    throw new SessionRefused("invalid_input", `a description is at most ${MAX_DESCRIPTION} characters`);
  }
  const members = [...new Set(input.members.map((member) => member.trim()).filter((member) => member !== ""))];
  if (members.length > TOOL_GROUP_MAX_MEMBERS || members.some((member) => member.length > TOOL_GROUP_MAX_MEMBER_LENGTH)) {
    throw new SessionRefused("invalid_input", `a group has at most ${TOOL_GROUP_MAX_MEMBERS} members of at most ${TOOL_GROUP_MAX_MEMBER_LENGTH} characters`);
  }
  const row = await host.withEnv(async (env) => {
    const taken = await env.uow.toolGroups.getByName(name);
    if (taken !== null && taken.id !== id) {
      throw new SessionConflict(ToolGroupErrorCode.NameTaken, `a tool group named '${name}' exists`);
    }
    return await env.uow.toolGroups.put(newToolGroup({ id, name, description, members }));
  });
  const { items: tools } = await listTools(host, { caller: input.caller });
  return { group: resolveToolGroup(customOf(row), tools) };
}

/** `tool_groups.delete`: remove a custom group. A derived one cannot be; one that is not there is `tool_group_not_found`. */
export async function deleteToolGroup(host: IHost, groupId: string): Promise<{ readonly removed: boolean }> {
  if (isDerivedToolGroupId(groupId)) {
    throw new SessionRefused(ToolGroupErrorCode.Derived, `'${groupId}' is a group the host derives from the registry; it cannot be removed`);
  }
  const removed = await host.withEnv((env) => env.uow.toolGroups.delete(groupId));
  if (!removed) {
    throw new SessionNotFound(ToolGroupErrorCode.NotFound, `no tool group has the id '${groupId}'`);
  }
  return { removed };
}
