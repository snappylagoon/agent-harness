import { AiNode, AiNodeOutput, AiOutcome } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import type { AiGraphStep } from "../../engine/Step";

/** A side call that failed with nobody waiting for it is still heard of. */
async function logIfItFailed(task: Promise<unknown>): Promise<void> {
  try {
    await task;
  } catch (error) {
    console.error(`a deferred side call failed: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`, error);
  }
}

/**
 * Run operation nodes **together**, so what follows an answer costs the slowest of them, not the sum.
 *
 *     const AFTERWARDS = new Afterwards([new Title({ once: true }), new FactExtraction()]);
 *
 * Each node runs as it would alone (its own entered and exited events, its own records and failure rule) on its own copy of
 * the step, concurrently. Their messages are appended in the order the nodes were given, so the record is the same every
 * time. A cancel reaches every one of them (each stops its own call), and ends the turn `canceled`; a `required` node that
 * fails fails the turn, with the others' records kept. With `later: true` the turn does not wait for them at all: it ends,
 * and what they find is gathered by `AiAgentRun.settled()` (a cancel asked for meanwhile still stops them), and so is what
 * is still running alongside the loop (`Alongside`), which the turn then does not wait for either.
 */
export class Afterwards extends AiNode {
  private readonly nodes: readonly AiNode[];
  private readonly later: boolean;

  constructor(nodes: Iterable<AiNode>, options: { later?: boolean; name?: string | null } = {}) {
    super(options.name ?? "afterwards");
    this.nodes = [...nodes];
    this.later = options.later ?? false;
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const together: AiGraphStep = { ...step, enteredBy: this.name };
    if (this.later) {
      // the turn does not wait: the calls run on, and `AiAgentRun.settled()` gathers their records. What runs alongside
      // too: the graph would otherwise wait for it at the end
      step.deferred.push(...step.background.map((task) => task.promise));
      step.background.length = 0;
      for (const node of this.nodes) {
        const running = node.invoke(node.inputFor(input.context), together);
        // a caller that never calls `settled()` still hears of it
        void logIfItFailed(running);
        step.deferred.push(running);
      }
      return AiNodeOutput.success();
    }
    const running = this.nodes.map((node) => node.invoke(node.inputFor(input.context), together));
    let outputs: AiNodeOutput[];
    try {
      outputs = await Promise.all(running);
    } catch (error) {
      // one threw: the others are waited for (they would spend and write nothing), then it goes on
      await Promise.allSettled(running);
      throw error;
    }
    const messages = outputs.flatMap((output) => output.messages);
    for (const output of outputs) {
      if (output.outcome === AiOutcome.Canceled) {
        return AiNodeOutput.canceled(output.reason, { error: output.error, messages });
      }
    }
    for (const output of outputs) {
      if (output.outcome === AiOutcome.Failed && output.error !== null) {
        return AiNodeOutput.failed(output.error, messages);
      }
    }
    return AiNodeOutput.success(messages);
  }
}
