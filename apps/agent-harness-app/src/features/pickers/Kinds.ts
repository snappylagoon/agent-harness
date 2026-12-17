import type { LucideIcon } from "lucide-react";
import { isRefusal } from "../../lib/Errors";
import { SkillIcon } from "../kinds/KindIcons";
import { disabledReason, originLabel } from "../chat/AgentPicker";
import { useSkillList, useToolList } from "../chat/Menus";
import { sessionSearchText } from "../palette/Palette";
import { scopeBadge } from "../settings/ScriptBadges";
import { sortProfiles, modeLabel } from "../settings/BrowserProfiles";
import type { ProfileRow } from "../settings/BrowserProfiles";
import { useAgentList, useBrowserProfileList, useMcpServerList, usePromptList, useSessionList, useSessionTypeList } from "./Hooks";

// What each kind of entity the picker can choose lists. A descriptor is a hook that answers `{items, status, hidden}` with rows already in the shape the
// picker draws; the kind of a picker is fixed for its life, so calling the hook of its kind is a stable hook call.
//
// The real size of each source (verified in packages/protocol/src/methods and packages/host/src/methods):
//  - sessions: `sessions.list` pages (limit 1 to 200, default 50); the picker asks for the first 200 and has no server text search.
//  - agents: `agents.list` has no params and no page: the whole catalogue (tens of rows).
//  - prompts: `prompts.list` has no page: the prompts of the operations (a few dozen). ConfigAdmin: a refusal (403, `*_forbidden`) or `prompts_not_configured` hides the picker.
//  - skills: `skills.list` has no limit param: every skill mounted; the render cap of 100 rows is what bounds the drawing.
//  - mcp: `mcp.servers.list` has no page: the servers declared (a handful).
//  - tools: `tools.list` with no session returns every tool of the registry (`listTools` in host/src/methods/Commands.ts: `host.kernel.root.tools.list()`):
//    the built-ins plus `<server>___<tool>` of the MCP servers, under the same ids an agent definition's `tools.enabled` names. No merge with
//    `mcp.servers.list` is needed. There is no limit param: the render cap bounds the drawing.
//  - session_types: `session_types.list` has no page: the types of the deployment (a few).
//  - browser_profiles: `browser_profiles.list` has no page: the access profiles of the machine (a few). The id is the profile NAME: an agent and a settings layer name a profile, not an id.

export const PICKER_KINDS = ["sessions", "agents", "prompts", "skills", "mcp", "tools", "session_types", "browser_profiles"] as const;
export type PickerKind = (typeof PICKER_KINDS)[number];

export type PickerItem = {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly group?: string;
  /** Why the row cannot be chosen; the row shows it and is off. */
  readonly disabledReason?: string;
  readonly searchText: string;
  readonly badge?: string;
};

export type PickerItems = { readonly items: readonly PickerItem[]; readonly status: "pending" | "error" | "success"; readonly hidden: boolean };

export type KindDescriptor = {
  readonly noun: string;
  /** The mark of a row and of a chosen chip, for a kind that has one (`features/kinds/KindIcons.ts`). */
  readonly icon?: LucideIcon;
  readonly useItems: () => PickerItems;
};

type Query<T> = { readonly data: readonly T[] | undefined; readonly status: "pending" | "error" | "success"; readonly error: unknown };

function itemsOf<T>(query: Query<T>, row: (one: T) => PickerItem, hide: (error: unknown) => boolean = () => false): PickerItems {
  return { items: (query.data ?? []).map(row), status: query.status, hidden: query.status === "error" && hide(query.error) };
}

const joined = (...parts: readonly (string | null | undefined)[]): string => parts.filter((one) => one !== null && one !== undefined && one !== "").join(" ");
const promptsOff = (error: unknown): boolean => isRefusal(error) || (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "prompts_not_configured");

/** The row of a browser profile: the name is the id (the association is by name), the mode is the badge, the patterns are searchable. */
export const browserProfileItem = (row: ProfileRow): PickerItem => ({ id: row.name, label: row.name, description: row.description, badge: modeLabel(row.mode), searchText: joined(row.name, row.description, ...row.patterns) });

export const KINDS: Readonly<Record<PickerKind, KindDescriptor>> = {
  sessions: {
    noun: "session",
    useItems: () => itemsOf(useSessionList(), (one) => ({ id: one.id, label: one.title ?? "Untitled session", searchText: sessionSearchText(one) })),
  },
  agents: {
    noun: "agent",
    useItems: () =>
      itemsOf(useAgentList(), (one) => {
        const reason = disabledReason(one);
        return { id: one.id, label: one.name, description: one.description, badge: originLabel(one.origin), searchText: joined(one.id, one.name, one.description), ...(reason === null ? {} : { disabledReason: reason }) };
      }),
  },
  prompts: {
    noun: "prompt",
    useItems: () => itemsOf(usePromptList(), (one) => ({ id: one.id, label: one.id, description: one.description, searchText: joined(one.id, one.description) }), promptsOff),
  },
  skills: {
    noun: "skill",
    icon: SkillIcon,
    useItems: () => itemsOf(useSkillList(true), (one) => ({ id: one.name, label: one.name, description: one.description, badge: scopeBadge(one.scope)?.label ?? originLabel(one.origin), searchText: joined(one.name, one.description) })),
  },
  mcp: {
    noun: "MCP server",
    useItems: () => itemsOf(useMcpServerList(), (one) => ({ id: one.id, label: one.id, description: one.target, badge: one.status, searchText: joined(one.id, one.target) })),
  },
  tools: {
    noun: "tool",
    useItems: () =>
      itemsOf(useToolList(null, true), (one) => {
        const group = one.server ?? one.plugin;
        return { id: one.name, label: one.name, description: one.description, badge: scopeBadge(one.scope) === null ? one.access : `${one.access}, ${scopeBadge(one.scope)!.label}`, searchText: joined(one.name, one.description, group), ...(group === null ? {} : { group }) };
      }),
  },
  session_types: {
    noun: "session type",
    useItems: () => itemsOf(useSessionTypeList(), (one) => ({ id: one.code, label: one.name, ...(one.description === null ? {} : { description: one.description }), searchText: joined(one.code, one.name, one.description) })),
  },
  browser_profiles: {
    noun: "browser profile",
    useItems: () => {
      const query = useBrowserProfileList();
      return itemsOf({ data: query.data === undefined ? undefined : sortProfiles(query.data), status: query.status, error: query.error }, browserProfileItem);
    },
  },
};
