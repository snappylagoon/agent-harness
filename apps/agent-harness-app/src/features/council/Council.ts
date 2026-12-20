import { MemberKind, RunPhase } from "@agent-harness/plugin-council/Ui";
import type { Member, RunState } from "@agent-harness/plugin-council/Ui";

export type FirstCouncilAsk = { readonly id: string; readonly focus: string; readonly context: string; readonly preset: string; readonly members: number };

export function councilArguments(focus: string, preset: string, count: number, context: string): string {
  const quote = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return `preset=${quote(preset)} members=${count} focus=${quote(focus)}${context === "" ? "" : ` context=${quote(context)}`}`;
}

export function activeCouncil(state: RunState): boolean {
  return state.phase === RunPhase.Queued || state.phase === RunPhase.Deliberating || state.phase === RunPhase.Synthesizing;
}

export function memberLabel(member: Member): string {
  const identity = member.kind === MemberKind.Model ? member.model : member.agentId;
  return member.role === undefined ? identity : `${member.role} · ${identity}`;
}
