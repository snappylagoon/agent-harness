import { AiNode, AiNodeOutput, AiOutcome } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import type { AiGraphStep } from "../../engine/Step";

async function logIfItFailed(task: Promise<unknown>): Promise<void> {
  try {
    await task;
  } catch (error) {
    console.error(`a deferred side call failed: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`, error);
  }
}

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
      step.deferred.push(...step.background.map((task) => task.promise));
      step.background.length = 0;
      for (const node of this.nodes) {
        const running = node.invoke(node.inputFor(input.context), together);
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
