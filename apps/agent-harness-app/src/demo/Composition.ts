import { promptTokens as tokens } from "@agent-harness/core/PromptTokens";
import type { DemoTurn } from "./Backend";
import { money } from "./Context";


export const DEMO_INPUT_TOKENS = 120;
export const DEMO_COMPACTION_TRIGGER = 150_000;
export const DEMO_OUTPUT_TOKENS = 40;
export const DEMO_CACHED_TOKENS = 80;
export const DEMO_PROMPT_DIGEST = "demo-prompt-digest";
/** The digest of the second model call of a turn that used a tool: its prompt differs from the first call. */
export const DEMO_PROMPT_DIGEST_AFTER_TOOL = "demo-prompt-digest-after-tool";

export function demoCache(depth: number): { cacheReadTokens: number; cacheWriteTokens: number } {
  return depth <= 1 ? { cacheReadTokens: 0, cacheWriteTokens: DEMO_CACHED_TOKENS } : { cacheReadTokens: DEMO_CACHED_TOKENS, cacheWriteTokens: 0 };
}
export const DEMO_CALL_COST = 0.0004;
const DEMO_OUTPUT_COST = 0.00016;

export type DemoComponent = { kind: string; name: string | null; tokens: number; estimatedTokens: number; costUsd: string | null };


function apportion(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (sum === 0) {
    return weights.map(() => 0);
  }
  const exact = weights.map((weight) => (weight * total) / sum);
  const whole = exact.map(Math.floor);
  let rest = total - whole.reduce((acc, value) => acc + value, 0);
  const fraction = (index: number): number => exact[index]! - Math.floor(exact[index]!);
  [...exact.keys()].sort((a, b) => fraction(b) - fraction(a) || a - b).forEach((index) => {
    if (rest > 0) {
      whole[index]! += 1;
      rest -= 1;
    }
  });
  return whole;
}

export function demoComposition(turns: readonly DemoTurn[]): { components: DemoComponent[]; estimated: number } {
  const sum = (pick: (turn: DemoTurn) => number): number => turns.reduce((total, turn) => total + pick(turn), 0);
  const estimates: [string, string | null, number][] = [
    ["system", null, 40],
    ["skill", "house-style", 30],
    ["tool_definition", "bash", 45],
    ["tool_definition", "write_note", 38],
    ["tool_definition", "agent_start", 33],
    ["tool_definition", "docs___search", 36],
    ["tool_definition", "docs___fetch", 22],
    ["user", null, sum((turn) => tokens(turn.userText) + 4)],
    ["assistant", null, sum((turn) => tokens(turn.assistantPreamble + turn.answerText) + 4)],
    ["tool_call", "write_note", sum((turn) => (turn.tool === null ? 0 : tokens(turn.tool.name + JSON.stringify(turn.tool.input))))],
    ["tool_result", "write_note", sum((turn) => tokens(turn.tool?.output ?? ""))],
  ];
  const present = estimates.filter(([, , estimate]) => estimate > 0);
  const scaled = apportion(present.map(([, , estimate]) => estimate), DEMO_INPUT_TOKENS);
  const inputCost = DEMO_CALL_COST - DEMO_OUTPUT_COST;
  return {
    estimated: present.reduce((total, [, , estimate]) => total + estimate, 0),
    components: present.map(([kind, name, estimate], index) => ({
      kind,
      name,
      tokens: scaled[index]!,
      estimatedTokens: estimate,
      costUsd: money((inputCost * scaled[index]!) / DEMO_INPUT_TOKENS),
    })),
  };
}

export const demoInputCost = money(DEMO_CALL_COST - DEMO_OUTPUT_COST);
export const demoOutputCost = money(DEMO_OUTPUT_COST);
