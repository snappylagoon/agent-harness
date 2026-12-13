import { expect } from "bun:test";

import { TraceKind } from "@agent-harness/plugin-trace/Builder";

import { StepRegistry } from "../../../Gherkin";
// the compaction and trace steps register on the shared full-loop registry: before this one copies it
import "../../FullLoop/CompactionSteps";
import { FullLoopWorld, fullLoopSteps } from "../../FullLoop/FullLoopSteps";

/** The full-loop world, where `$LONG_SUMMARY` in a scripted reply is a summary far over the budget a short conversation is given. */
export class TraceWorld extends FullLoopWorld {
  override fill(text: string): string {
    const long = JSON.stringify({ summary: "word ".repeat(700).trim(), left_out: "", keep_messages: [] });
    return super.fill(text).replaceAll("$LONG_SUMMARY", long);
  }
}

export const steps = new StepRegistry<TraceWorld>();
steps.use(fullLoopSteps as unknown as StepRegistry<TraceWorld>);

steps.step("summary step {int} of the trace is over its budget, with its size and target", (world: TraceWorld, number: number) => {
  const node = world.nodes(TraceKind.Summary)[number - 1]!;
  expect((node.data["result"] as Record<string, unknown>)["overBudget"]).toBe(true);
  expect(Number((node.data["result"] as Record<string, unknown>)["tokens"])).toBeGreaterThan(Number((node.data["result"] as Record<string, unknown>)["targetTokens"]));
  expect(Number((node.data["result"] as Record<string, unknown>)["targetTokens"])).toBeGreaterThan(0);
});

steps.step("summary step {int} of the trace is within its budget", (world: TraceWorld, number: number) => {
  expect((world.nodes(TraceKind.Summary)[number - 1]!.data["result"] as Record<string, unknown>)["overBudget"]).toBe(false);
});

steps.step("the last {string} event says the summary is over its budget", (world: TraceWorld, kind: string) => {
  const found = world.agentEvents.filter((event) => event.kind === kind);
  expect(found.length).toBeGreaterThan(0);
  expect((found.at(-1) as unknown as { run: { result: unknown } }).run.result).toMatchObject({ overBudget: true });
});
