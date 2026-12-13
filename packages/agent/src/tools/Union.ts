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

/**
 * Several tool runtimes as one, each tool under the name its runtime lists it by; and a runtime narrowed to a grant.
 *
 *     union(sourcesRuntime, new McpRuntime("tools", http(url)))   // what a spec's sources and its MCP servers serve
 *     new AiGrantedTools(runtime, ["jira___get_issue"])            // only these, whatever the runtime serves
 *
 * - **`AiToolUnion`**: lists what each runtime lists for the run's enabled tools, and sends a call to the runtime that
 *   listed it. A name two runtimes both list is refused when listed (`Error`), never resolved by order. Unlike
 *   `AiToolRouter`, no runtime's names are prefixed: a spec-named MCP server's tools keep the names it serves (a client's
 *   bundle already serves `target___tool`). Unlike `withOwnTools`, nothing is offered past the enabled list: these are
 *   tools the agent was given, so its grant, access, approvals and screen apply to them.
 * - **`AiGrantedTools`**: a runtime that lists and invokes only the granted names. A call to any other is refused
 *   (`not_granted`) and never reaches the runtime: the grant is checked here as well as by whoever serves the tools.
 *
 * Every runtime's lifetime is passed on: opened for the run, closed after it.
 */
function refused(code: string, message: string): AiToolFailed {
  return aiToolFailedWith(AiToolErrorKind.Denied, code, message, false);
}

/** What the wrappers share: they hold runtimes, open them for a run and close them after it. */
abstract class Lifetimes {
  private stack: AiLifetimes | null = null;
  private opening: Promise<AiLifetimes> | null = null;

  protected constructor(private readonly held: readonly IAiToolRuntime[]) {}

  async open(): Promise<this> {
    // a second open reuses the stack held or being entered: the first is never replaced, so it is never leaked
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

  /** Whether the source that serves the tool says the call needs no asking. */
  unasked(call: AiUnaskedCall): boolean {
    return this.owner.get(call.tool)?.unasked?.(call) === true;
  }
}

/** The given runtimes as one; the one itself when there is one; `null` for none. */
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

  /** Whether the runtime says this call needs no asking (see `IAiToolRuntime.unasked`). */
  unasked(call: AiUnaskedCall): boolean {
    return this.runtime.unasked?.(call) === true;
  }
}
