import { DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT, canonicalAgentId } from "@agent-harness/client-sdk";
import { BotIcon, CompassIcon, FileDiffIcon, FileIcon, GlobeIcon, HammerIcon, KanbanIcon, MessageCircle, PlugIcon, RobotArmIcon, ScanSearchIcon, SquareTerminalIcon, UsersIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { PaneKind } from "./Constants";


export const AgentRole = { Assistant: DEFAULT_PROJECT_AGENT, Builder: "builder", Explorer: "explorer", Reviewer: "reviewer" } as const;
export type AgentRole = (typeof AgentRole)[keyof typeof AgentRole];

export const PANE_ICON: Readonly<Record<PaneKind, LucideIcon>> = {
  [PaneKind.Chat]: MessageCircle,
  [PaneKind.Tasks]: KanbanIcon,
  [PaneKind.Terminal]: SquareTerminalIcon,
  [PaneKind.Browser]: GlobeIcon,
  [PaneKind.Changes]: FileDiffIcon,
  [PaneKind.File]: FileIcon,
  [PaneKind.Plugin]: PlugIcon,
};

export const COUNCIL_ICON: LucideIcon = UsersIcon;

export const ROLE_ICON: Readonly<Record<AgentRole, LucideIcon>> = {
  [AgentRole.Assistant]: RobotArmIcon,
  [AgentRole.Builder]: HammerIcon,
  [AgentRole.Explorer]: CompassIcon,
  [AgentRole.Reviewer]: ScanSearchIcon,
};

const roleOf = (agentRef: string): string => {
  const id = canonicalAgentId(agentRef);
  return id === LEGACY_PROJECT_AGENT ? DEFAULT_PROJECT_AGENT : id;
};

const roles: readonly string[] = Object.values(AgentRole);
const isAgentRole = (value: string): value is AgentRole => roles.includes(value);

export function tabIconOf(kind: PaneKind, agentRef?: string, council = false): LucideIcon {
  if (kind === PaneKind.Chat && council) return COUNCIL_ICON;
  const role = agentRef === undefined ? undefined : roleOf(agentRef);
  return kind === PaneKind.Chat && role !== undefined && isAgentRole(role) ? ROLE_ICON[role] : PANE_ICON[kind];
}

export function agentIconOf(agentRef: string | null | undefined): LucideIcon {
  const role = agentRef == null ? undefined : roleOf(agentRef.replace(/^agent_/, ""));
  return role !== undefined && isAgentRole(role) ? ROLE_ICON[role] : BotIcon;
}
