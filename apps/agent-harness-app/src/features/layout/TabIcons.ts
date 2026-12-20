import { DEFAULT_PROJECT_AGENT } from "@agent-harness/client-sdk";
import { BotIcon, CompassIcon, FileDiffIcon, FileIcon, GlobeIcon, HammerIcon, KanbanIcon, MessageCircle, PlugIcon, RobotArmIcon, ScanSearchIcon, SquareTerminalIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { PaneKind } from "./Constants";


export const AgentRole = { Orchestrator: DEFAULT_PROJECT_AGENT, Builder: "builder", Explorer: "explorer", Reviewer: "reviewer" } as const;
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

export const ROLE_ICON: Readonly<Record<AgentRole, LucideIcon>> = {
  [AgentRole.Orchestrator]: RobotArmIcon,
  [AgentRole.Builder]: HammerIcon,
  [AgentRole.Explorer]: CompassIcon,
  [AgentRole.Reviewer]: ScanSearchIcon,
};

const roles: readonly string[] = Object.values(AgentRole);
const isAgentRole = (value: string): value is AgentRole => roles.includes(value);

export function tabIconOf(kind: PaneKind, agentRef?: string): LucideIcon {
  return kind === PaneKind.Chat && agentRef !== undefined && isAgentRole(agentRef) ? ROLE_ICON[agentRef] : PANE_ICON[kind];
}

export function agentIconOf(agentRef: string | null | undefined): LucideIcon {
  const role = agentRef?.replace(/^agent_/, "");
  return role !== undefined && isAgentRole(role) ? ROLE_ICON[role] : BotIcon;
}
