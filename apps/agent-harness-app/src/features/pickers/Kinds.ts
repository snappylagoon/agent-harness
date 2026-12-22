import type { LucideIcon } from "lucide-react";
import { isRefusal } from "../../lib/Errors";
import { PromptIcon, SkillIcon } from "../kinds/KindIcons";
import { disabledReason, originLabel } from "../chat/AgentPicker";
import { useSkillList, useToolList } from "../chat/Menus";
import { sessionSearchText } from "../palette/Palette";
import { scopeBadge } from "../settings/ScriptBadges";
import { sortProfiles, modeLabel } from "../settings/BrowserProfiles";
import type { ProfileRow } from "../settings/BrowserProfiles";
import { useAgentList, useBrowserProfileList, useMcpServerList, usePromptList, useSessionList, useSessionTypeList, useUserPromptCatalogue } from "./Hooks";
import { useLabels } from "../labels/Labels";
import { LabelTargetKind } from "@agent-harness/protocol/Labels";


export const PICKER_KINDS = ["sessions", "agents", "prompts", "user_prompts", "skills", "mcp", "tools", "session_types", "browser_profiles"] as const;
export type PickerKind = (typeof PICKER_KINDS)[number];

export type PickerItem = {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly group?: string;
  readonly disabledReason?: string;
  readonly searchText: string;
  readonly badge?: string;
};

export type PickerItems = { readonly items: readonly PickerItem[]; readonly status: "pending" | "error" | "success"; readonly hidden: boolean };

export type KindDescriptor = {
  readonly noun: string;
  readonly icon?: LucideIcon;
  readonly useItems: () => PickerItems;
};

type Query<T> = { readonly data: readonly T[] | undefined; readonly status: "pending" | "error" | "success"; readonly error: unknown };

function itemsOf<T>(query: Query<T>, row: (one: T) => PickerItem, hide: (error: unknown) => boolean = () => false): PickerItems {
  return { items: (query.data ?? []).map(row), status: query.status, hidden: query.status === "error" && hide(query.error) };
}

const joined = (...parts: readonly (string | null | undefined)[]): string => parts.filter((one) => one !== null && one !== undefined && one !== "").join(" ");
const promptsOff = (error: unknown): boolean => isRefusal(error) || (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "prompts_not_configured");

export const browserProfileItem = (row: ProfileRow): PickerItem => ({ id: row.name, label: row.name, description: row.description, badge: modeLabel(row.mode), searchText: joined(row.name, row.description, ...row.patterns) });

export const KINDS: Readonly<Record<PickerKind, KindDescriptor>> = {
  sessions: {
    noun: "session",
    useItems: () => itemsOf(useSessionList(), (one) => ({ id: one.id, label: one.title ?? "Untitled session", searchText: sessionSearchText(one) })),
  },
  agents: {
    noun: "agent",
    useItems: () => {
      const labels = useLabels(LabelTargetKind.Agent);
      return itemsOf(useAgentList(), (one) => {
        const reason = disabledReason(one);
        return { id: one.id, label: one.name, description: one.description, badge: originLabel(one.origin), searchText: joined(one.id, one.name, one.description, labels.searchText(one.id)), ...(reason === null ? {} : { disabledReason: reason }) };
      });
    },
  },
  prompts: {
    noun: "prompt",
    useItems: () => {
      const labels = useLabels(LabelTargetKind.Prompt);
      return itemsOf(usePromptList(), (one) => ({ id: one.id, label: one.id, description: one.description, searchText: joined(one.id, one.description, labels.searchText(one.id)) }), promptsOff);
    },
  },
  user_prompts: {
    noun: "prompt",
    icon: PromptIcon,
    useItems: () => {
      const labels = useLabels(LabelTargetKind.Prompt);
      return itemsOf(
        useUserPromptCatalogue(),
        (one) => ({
          id: one.name,
          label: `!${one.name}`,
          description: one.description,
          badge: one.origin,
          searchText: joined(one.name, one.description, labels.searchText(one.id)),
          ...(one.enabled ? {} : { disabledReason: one.disabledReason ?? "disabled" }),
        }),
      );
    },
  },
  skills: {
    noun: "skill",
    icon: SkillIcon,
    useItems: () => {
      const labels = useLabels(LabelTargetKind.Skill);
      return itemsOf(useSkillList(true), (one) => ({ id: one.name, label: one.name, description: one.description, badge: scopeBadge(one.scope)?.label ?? originLabel(one.origin), searchText: joined(one.name, one.description, labels.searchText(one.name)) }));
    },
  },
  mcp: {
    noun: "MCP server",
    useItems: () => itemsOf(useMcpServerList(), (one) => ({ id: one.id, label: one.id, description: one.target, badge: one.status, searchText: joined(one.id, one.target) })),
  },
  tools: {
    noun: "tool",
    useItems: () => {
      const labels = useLabels(LabelTargetKind.Tool);
      return itemsOf(useToolList(null, true), (one) => {
        const group = one.server ?? one.plugin;
        return { id: one.name, label: one.name, description: one.description, badge: scopeBadge(one.scope) === null ? one.access : `${one.access}, ${scopeBadge(one.scope)!.label}`, searchText: joined(one.name, one.description, group, labels.searchText(one.name)), ...(group === null ? {} : { group }) };
      });
    },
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
