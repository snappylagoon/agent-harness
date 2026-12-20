import { agentDisplayName } from "@agent-harness/client-sdk";
import { COUNCIL_CONFIGURE_COMMAND, MemberKind, RunPhase, sessionRosterSchema } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, Member, RunState } from "@agent-harness/plugin-council/Ui";
import type { ContextReference } from "../../slots/Slots";

export type CouncilAsk = { readonly id: string; readonly focus: string; readonly roster: CouncilRoster; readonly references: readonly ContextReference[] };

export function councilRosterCommand(sessionId: string, roster: CouncilRoster) {
  return { sessionId, command: COUNCIL_CONFIGURE_COMMAND, arguments: { roster: JSON.stringify(sessionRosterSchema.parse(roster)) }, confirmed: true };
}

export function councilArguments({ id, focus, roster, references }: CouncilAsk) {
  return { request_id: id, focus, roster: JSON.stringify(roster), ...(references.length === 0 ? {} : { references: JSON.stringify(references) }) };
}

export function activeCouncil(state: RunState): boolean {
  return state.phase === RunPhase.Queued || state.phase === RunPhase.Deliberating || state.phase === RunPhase.Synthesizing;
}

export function memberLabel(member: Member): string {
  const identity = member.kind === MemberKind.Model ? member.model || "Custom" : agentDisplayName(member.agentId);
  return member.role === undefined ? identity : `${member.role} · ${identity}`;
}
