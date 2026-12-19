import { DEFAULT_PROJECT_AGENT } from "@agent-harness/client-sdk";
import { BotIcon, CompassIcon, FileDiffIcon, FileIcon, GlobeIcon, HammerIcon, KanbanIcon, MessageCircle, PlugIcon, RobotArmIcon, ScanSearchIcon, SquareTerminalIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { PaneKind } from "./Constants";

// The icon of a dock tab, so the kind of a tab reads at a glance. One table per axis, nothing scattered: `PANE_ICON` is keyed by every pane kind (a new kind without
// an icon does not compile) and `ROLE_ICON` by the shipped agent roles of `config/agents/`. A chat tab shows its agent's role icon when the session's agent is one
// of the roles; any other agent (custom, or unknown while the session loads) falls back to the plain chat icon.

/** The shipped agents that get an icon of their own: the ids of `config/agents/<role>.agent.yaml` (the orchestrator's is the protocol's `DEFAULT_PROJECT_AGENT`). */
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

/** The icon of a tab of `kind`; for a chat, `agentRef` (the session's agent) picks the role icon when it is one of the roles. */
export function tabIconOf(kind: PaneKind, agentRef?: string): LucideIcon {
  return kind === PaneKind.Chat && agentRef !== undefined && isAgentRole(agentRef) ? ROLE_ICON[agentRef] : PANE_ICON[kind];
}

/** The icon of an agent in a message bubble: its role icon when it is one of the roles, else the sub-agent robot of the sub-agent rows. */
export function agentIconOf(agentRef: string | null | undefined): LucideIcon {
  const role = agentRef?.replace(/^agent_/, "");
  return role !== undefined && isAgentRole(role) ? ROLE_ICON[role] : BotIcon;
}
