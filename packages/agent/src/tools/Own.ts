import {
  aiToolFailedWith,
  aiToolListEverything,
  aiToolListOf,
  AiToolErrorKind,
  type AiToolInvocation,
  type AiToolList,
  type AiToolOutcome,
  type AiToolSpec,
  type IAiToolRuntime,
  type AiUnaskedCall,
} from "./Contract";
import { AiLifetimes, enterAll } from "./Lifetime";

/**
 * An agent's own tools beside the ones it was given: always offered, under their own names.
 *
 *     withOwnTools(runtime, skillsRuntime, codeRuntime)
 *
 * Some tools are not the agent's to be granted but part of what it is: the `skills` tool of an agent whose skills load
 * on demand, and the code tools of one whose skills carry code. They are offered whatever the enabled list says (a grant
 * names the tools the agent may reach, and these reach nothing outside the run), keep their own names (no `mount___`
 * prefix), and a call to one is answered by it. Every runtime's lifetime is passed on: opened for the run, closed after
 * it, so a sandbox a code tool started is stopped when the run ends.
 */
export class AiOwnTools implements IAiToolRuntime {
  /** Listed whatever the enabled list holds, even none (`resolveTools`). */
  readonly offersOwn = true;

  private readonly owner = new Map<string, IAiToolRuntime>();

  private stack: AiLifetimes | null = null;

  constructor(
    private readonly runtime: IAiToolRuntime | null,
    private readonly own: readonly IAiToolRuntime[],
  ) {}

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    const given = this.runtime !== null ? await this.runtime.tools(enabled) : [];
    const names = new Set(given.map((spec) => spec.tool.name));
    const listed = [...given];
    for (const runtime of this.own) {
      for (const spec of await runtime.tools(aiToolListEverything())) {
        if (names.has(spec.tool.name)) {
          throw new Error(`the session's own tool '${spec.tool.name}' has the name of a tool it was given`);
        }
        names.add(spec.tool.name);
        this.owner.set(spec.tool.name, runtime);
        listed.push(spec);
      }
    }
    return listed;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    const owner = this.owner.get(call.tool);
    if (owner !== undefined) {
      // offered whatever the enabled list said: the agent's own
      return owner.invoke({ ...call, enabled: aiToolListOf([call.tool]) });
    }
    if (this.runtime === null) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "not_enabled", `${call.tool} is not a tool of this session`, false);
    }
    return this.runtime.invoke(call);
  }

  /** The agent's own tools never are; a tool it was given says for itself. */
  unasked(call: AiUnaskedCall): boolean {
    return !this.owner.has(call.tool) && this.runtime?.unasked?.(call) === true;
  }

  async open(): Promise<this> {
    this.stack = await enterAll([this.runtime, ...this.own]);
    return this;
  }

  async aclose(): Promise<void> {
    const stack = this.stack;
    this.stack = null;
    if (stack !== null) {
      await stack.aclose();
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.aclose();
  }
}

/** `runtime` with the session's own tools beside it; `runtime` itself when there are none. */
export function withOwnTools(
  runtime: IAiToolRuntime | null | undefined,
  ...own: (IAiToolRuntime | null | undefined)[]
): IAiToolRuntime | null {
  const kept = own.filter((candidate): candidate is IAiToolRuntime => candidate !== null && candidate !== undefined);
  if (kept.length === 0) {
    return runtime ?? null;
  }
  return new AiOwnTools(runtime ?? null, kept);
}
