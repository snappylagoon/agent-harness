import { agentDisplayName } from "@agent-harness/client-sdk";
import { COUNCIL_CONFIGURE_COMMAND, MemberKind, RunPhase, sessionRosterSchema } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, CouncilRun, Member } from "@agent-harness/plugin-council/Ui";
import type { ContextReference } from "../../slots/Slots";

export type CouncilAsk = { readonly id: string; readonly focus: string; readonly roster: CouncilRoster; readonly references: readonly ContextReference[] };

export function councilRosterCommand(sessionId: string, roster: CouncilRoster) {
  return { sessionId, command: COUNCIL_CONFIGURE_COMMAND, arguments: { roster: JSON.stringify(sessionRosterSchema.parse(roster)) }, confirmed: true };
}

export function activeCouncil(run: Pick<CouncilRun, "phase">): boolean {
  return run.phase === RunPhase.FanningOut || run.phase === RunPhase.Waiting;
}

export function memberLabel(member: Member): string {
  const identity = member.kind === MemberKind.Model ? member.model || "Custom" : agentDisplayName(member.agentId);
  return member.role === undefined ? identity : `${member.role} · ${identity}`;
}
