import { AiCall, type IAiGenerator, deferred } from "@agent-harness/core";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { aiBackgroundTask } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";

/**
 * Start operation nodes that run **alongside the loop**, so a side call that does not need the answer costs the turn
 * nothing: it is made while the model answers, not after.
 *
 *     graph.prepend(new Alongside([new Title({ once: true })]))       // the title, made from the request while it is answered
 *
 * Each node runs as it would alone (its own entered and exited events, its own records) on its own copy of the step, in a
 * task the graph holds (`step.background`). This node returns at once, with nothing; the graph **joins** the tasks before
 * the turn ends, whatever the ending, and before it suspends, and appends what they returned then, in the order they were
 * started (`AiGraph.joined`). So their records are on the turn's record before it ends, as an `Afterwards` node's are.
 *
 * - **Their events are emitted as they happen**, interleaved with the loop's: the emitter numbers and delivers one event at
 *   a time (`AiEmitter`), so a commit sink still sees each `seq` after the one before it. What a node said on an event (a
 *   title: its `operation.completed`) is known before its record lands.
 * - **Its first model call goes out before the loop's**: this node waits until each node has started its first call (or
 *   finished without one) before the loop goes on. It costs the time to send a request, and the order of the calls is then
 *   the same every time, for a trace and for a scripted test.
 * - **A cancel reaches them** through the turn's cancellation (each stops its own call); a run that throws stops them.
 * - **Their outcome never changes the turn's**: `required` has no effect here. A node that fails leaves what it returned (a
 *   title its stand-in) and the turn goes on, as it would after the answer.
 * - **A node already running is not started again**, when a redirect enters the graph again.
 * - With `Afterwards({ later: true })`, what is still running at the answer is left to `AiAgentRun.settled()` too.
 */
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

/** Until the first of them finishes, however it finishes: `asyncio.wait(..., FIRST_COMPLETED)` raises nothing. */
async function firstOf(started: Promise<void>, task: Promise<unknown>): Promise<void> {
  const settled = (async (): Promise<void> => {
    try {
      await task;
    } catch {
      // the graph joins the task and reads its failure there
    }
  })();
  await Promise.race([started, settled]);
}

/**
 * The step's generator, as a node run alongside the loop is given it: it says when that node's first model call has started
 * (its `AiCall`'s `started`, or at once for a call that has no hooks), and is the generator in every other way.
 */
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
