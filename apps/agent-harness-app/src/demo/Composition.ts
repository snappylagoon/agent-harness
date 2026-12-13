import type { DemoTurn } from "./Backend";
import { money } from "./Context";

// The accounting of the demo world: every demo turn is one model call that reported 120 input and 40 output tokens and cost $0.0004 (the
// input a part of it, the output the rest), so the numbers of the meter, the turn options, the header and the usage screens come from one
// place and agree, as the host's do. The composition of a call is estimated from the demo agent's parts and scaled to the 120 reported.

export const DEMO_INPUT_TOKENS = 120;
export const DEMO_OUTPUT_TOKENS = 40;
/** The part of a demo request the model caches: the first turn of a session writes it, every later turn reads it back. */
export const DEMO_CACHED_TOKENS = 80;

export function demoCache(depth: number): { cacheReadTokens: number; cacheWriteTokens: number } {
  return depth <= 1 ? { cacheReadTokens: 0, cacheWriteTokens: DEMO_CACHED_TOKENS } : { cacheReadTokens: DEMO_CACHED_TOKENS, cacheWriteTokens: 0 };
}
export const DEMO_CALL_COST = 0.0004;
const DEMO_OUTPUT_COST = 0.00016;

export type DemoComponent = { kind: string; name: string | null; tokens: number; estimatedTokens: number; costUsd: string | null };

const tokens = (text: string): number => Math.ceil(text.length / 4);

/** `weights` fitted to `total` by largest remainder: whole numbers that add up to it. */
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

/** What the demo agent's last request was made of, for a timeline whose turns are `turns`: estimated, then scaled to what was reported. */
export function demoComposition(turns: readonly DemoTurn[]): { components: DemoComponent[]; estimated: number } {
  const sum = (pick: (turn: DemoTurn) => number): number => turns.reduce((total, turn) => total + pick(turn), 0);
  const estimates: [string, string | null, number][] = [
    ["system", null, 40],
    ["skill", "house-style", 30],
    ["tool_definition", "bash", 45],
    ["tool_definition", "write_note", 38],
    ["tool_definition", "delegate", 33],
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
