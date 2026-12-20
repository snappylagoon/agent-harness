import {
  aiToolFailedWith,
  aiToolListOf,
  AiToolErrorKind,
  type AiToolFailed,
  type AiToolInvocation,
  type AiToolList,
  type AiToolOutcome,
  type AiToolSpec,
  type IAiToolRuntime,
  type AiUnaskedCall,
} from "./Contract";
import { AiLifetimes, enterAll } from "./Lifetime";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

function refused(code: string, message: string): AiToolFailed {
  return aiToolFailedWith(AiToolErrorKind.Denied, code, message, false);
}

abstract class Lifetimes {
  private stack: AiLifetimes | null = null;
  private opening: Promise<AiLifetimes> | null = null;

  protected constructor(private readonly held: readonly IAiToolRuntime[]) {}

  async open(): Promise<this> {
    if (this.stack !== null) {
      return this;
    }
    this.opening ??= enterAll(this.held);
    try {
      this.stack = await this.opening;
    } finally {
      this.opening = null;
    }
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

export class AiToolUnion extends Lifetimes implements IAiToolRuntime {
  private readonly runtimes: readonly IAiToolRuntime[];

  private owner = new Map<string, IAiToolRuntime>();

  constructor(runtimes: Iterable<IAiToolRuntime>) {
    const held = [...runtimes];
    super(held);
    this.runtimes = held;
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    const listed: AiToolSpec[] = [];
    const owner = new Map<string, IAiToolRuntime>();
    for (const runtime of this.runtimes) {
      for (const spec of await runtime.tools(enabled)) {
        if (owner.has(spec.tool.name)) {
          throw new Error(`two of the session's tool sources serve a tool named '${spec.tool.name}'`);
        }
        owner.set(spec.tool.name, runtime);
        listed.push(spec);
      }
    }
    this.owner = owner;
    return listed;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    if (!this.owner.has(call.tool)) {
      await this.tools(aiToolListOf([...call.enabled.names, call.tool]));
    }
    const owner = this.owner.get(call.tool);
    if (owner === undefined) {
      return refused(AiErrorCode.UnknownTool, `no tool source of this session serves '${call.tool}'`);
    }
    return owner.invoke(call);
  }

  unasked(call: AiUnaskedCall): boolean {
    return this.owner.get(call.tool)?.unasked?.(call) === true;
  }
}

export function union(...runtimes: (IAiToolRuntime | null | undefined)[]): IAiToolRuntime | null {
  const given = runtimes.filter((runtime): runtime is IAiToolRuntime => runtime !== null && runtime !== undefined);
  if (given.length === 0) {
    return null;
  }
  return given.length === 1 ? (given[0] ?? null) : new AiToolUnion(given);
}

export class AiGrantedTools extends Lifetimes implements IAiToolRuntime {
  private readonly grant: ReadonlySet<string>;

  constructor(
    private readonly runtime: IAiToolRuntime,
    grant: Iterable<string>,
  ) {
    super([runtime]);
    this.grant = new Set(grant);
  }

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    return (await this.runtime.tools(enabled)).filter((spec) => this.grant.has(spec.tool.name));
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    if (!this.grant.has(call.tool)) {
      return refused(AiErrorCode.NotGranted, `'${call.tool}' is not among the tools granted from this server`);
    }
    return this.runtime.invoke(call);
  }

  unasked(call: AiUnaskedCall): boolean {
    return this.runtime.unasked?.(call) === true;
  }
}
