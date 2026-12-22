import { AiCall, type IAiGenerator, deferred } from "@agent-harness/core";
import { AiNode, AiNodeOutput, AiOutcome } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { aiBackgroundTask } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";

/**
 * Runs its nodes at the same time.
 *
 * Default: each node is a background task the graph joins before the turn ends or suspends. The node returns at once
 * (when each child has started its model call or settled) and adds no message itself.
 *
 * `join: true`: the node waits for every child to settle, and returns their messages in the order the nodes were
 * given. The context after it is then the one the same nodes would give run one after the other.
 * Outcome: all children succeed -> success; else the first child (in node order) that failed, was canceled or
 * suspended decides the outcome. The messages of all children are kept.
 */
export class Alongside extends AiNode {
  private readonly nodes: readonly AiNode[];
  private readonly join: boolean;

  constructor(nodes: Iterable<AiNode>, options: { name?: string | null; join?: boolean } = {}) {
    super(options.name ?? "alongside");
    this.nodes = [...nodes];
    this.join = options.join ?? false;
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    return this.join ? await this.joined(input, step) : await this.detached(input, step);
  }

  private async joined(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const together: AiGraphStep = { ...step, enteredBy: this.name };
    const outputs = await Promise.all(this.nodes.map((node) => node.invoke(node.inputFor(input.context), together)));
    const messages = outputs.flatMap((output) => output.messages);
    const stopped = outputs.find((output) => output.outcome !== AiOutcome.Success);
    return stopped === undefined ? AiNodeOutput.success(messages) : { ...stopped, messages };
  }

  private async detached(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const running = new Set(step.background.map((task) => task.name));
    const waits: Promise<void>[] = [];
    for (const node of this.nodes) {
      const label = `${this.name}:${node.name}`;
      if (running.has(label)) {
        continue;
      }
      const started = deferred();
      const alone: AiGraphStep = { ...step, enteredBy: this.name, generator: new Announcing(step.generator, started.resolve) };
      const promise = node.invoke(node.inputFor(input.context), alone);
      step.background.push(aiBackgroundTask(label, promise));
      waits.push(firstOf(started.promise, promise));
    }
    await Promise.all(waits);
    return AiNodeOutput.success();
  }
}

async function firstOf(started: Promise<void>, task: Promise<unknown>): Promise<void> {
  const settled = (async (): Promise<void> => {
    try {
      await task;
    } catch {
    }
  })();
  await Promise.race([started, settled]);
}

class Announcing implements IAiGenerator {
  private said = false;

  constructor(
    private readonly inner: IAiGenerator,
    private readonly started: () => void,
  ) {}

  capabilities(modelId: string): ReturnType<IAiGenerator["capabilities"]> {
    return this.inner.capabilities(modelId);
  }

  textSettings(address: string, values?: Readonly<Record<string, unknown>>): ReturnType<IAiGenerator["textSettings"]> {
    return this.inner.textSettings(address, values);
  }

  generate(...args: Parameters<IAiGenerator["generate"]>): ReturnType<IAiGenerator["generate"]> {
    return this.announced(this.inner.generate(...args));
  }

  stream(...args: Parameters<IAiGenerator["stream"]>): ReturnType<IAiGenerator["stream"]> {
    return this.announced(this.inner.stream(...args));
  }

  private announced<T>(call: T): T {
    if (this.said) {
      return call;
    }
    if (call instanceof AiCall) {
      call.onStarted(() => this.say());
    } else {
      this.say();
    }
    return call;
  }

  private say(): void {
    if (!this.said) {
      this.said = true;
      this.started();
    }
  }
}
