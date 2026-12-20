import { AiCall, type IAiGenerator, deferred } from "@agent-harness/core";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { aiBackgroundTask } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";

export class Alongside extends AiNode {
  private readonly nodes: readonly AiNode[];

  constructor(nodes: Iterable<AiNode>, options: { name?: string | null } = {}) {
    super(options.name ?? "alongside");
    this.nodes = [...nodes];
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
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
