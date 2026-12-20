import { MemberKind, RunPhase } from "@agent-harness/plugin-council/Ui";
import type { Member, RunState } from "@agent-harness/plugin-council/Ui";

/** Local choices only decorate the command; the persisted run remains the lifecycle owner. */
export function councilArguments(focus: string, preset: string, count: number): string {
  const quote = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return `preset=${quote(preset)} members=${count} focus=${quote(focus)}`;
}

export function activeCouncil(state: RunState): boolean {
  return state.phase === RunPhase.Queued || state.phase === RunPhase.Deliberating || state.phase === RunPhase.Synthesizing;
}

export function memberLabel(member: Member): string {
  const identity = member.kind === MemberKind.Model ? member.model : member.agentId;
  return member.role === undefined ? identity : `${member.role} · ${identity}`;
}
