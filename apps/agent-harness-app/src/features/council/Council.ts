import { MemberKind, RunPhase } from "@agent-harness/plugin-council/Ui";
import type { CouncilRoster, Member, RunState } from "@agent-harness/plugin-council/Ui";
import type { ContextReference } from "../../slots/Slots";

export type CouncilAsk = { readonly id: string; readonly focus: string; readonly roster: CouncilRoster; readonly references: readonly ContextReference[] };

export function councilArguments({ id, focus, roster, references }: CouncilAsk) {
  return { request_id: id, focus, roster: JSON.stringify(roster), ...(references.length === 0 ? {} : { references: JSON.stringify(references) }) };
}

export function activeCouncil(state: RunState): boolean {
  return state.phase === RunPhase.Queued || state.phase === RunPhase.Deliberating || state.phase === RunPhase.Synthesizing;
}

export function memberLabel(member: Member): string {
  const identity = member.kind === MemberKind.Model ? member.model : member.agentId;
  return member.role === undefined ? identity : `${member.role} · ${identity}`;
}
