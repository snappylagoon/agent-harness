import { AiToolSchema } from "@agent-harness/core/ToolDefinition";
import { repr } from "@agent-harness/core/Base";
import {
  AiToolErrorKind,
  aiToolFailedWith,
  aiToolListOf,
  aiToolSpecWith,
  type AiToolFailed,
  type AiToolInvocation,
  type AiToolList,
  type AiToolOutcome,
  type AiToolSpec,
  type IAiToolRuntime,
  type AiUnaskedCall,
} from "./Contract";
import { AiLifetimes } from "./Lifetime";

export const SEPARATOR = "___";
const MOUNT = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

export class AiToolCompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiToolCompositionError";
  }
}

export type AiToolMount = {
  readonly name: string;
  readonly runtime: IAiToolRuntime;
};

function denied(code: string, message: string): AiToolFailed {
  return aiToolFailedWith(AiToolErrorKind.Denied, code, message, false);
}

export class AiToolRouter implements IAiToolRuntime {
  private readonly mounts: readonly AiToolMount[];

  private readonly direct: ReadonlyMap<string, AiToolMount>;

  private stack: AiLifetimes | null = null;

  private depth = 0;

  constructor(mounts: readonly AiToolMount[]) {
    this.mounts = [...mounts];
    const names = this.mounts.map((mount) => mount.name);
    for (const mount of this.mounts) {
      if (!MOUNT.test(mount.name)) {
        throw new AiToolCompositionError(
          `mount ${repr(mount.name)} must be letters, digits and single hyphens, so ${repr(SEPARATOR)} can split a name`,
        );
      }
    }
    if (new Set(names).size !== names.length) {
      const twice = [...new Set(names.filter((name) => names.filter((other) => other === name).length > 1))].sort();
      throw new AiToolCompositionError(`two mounts are named ${repr(twice)}`);
    }
    this.direct = new Map(this.mounts.map((mount) => [mount.name, mount]));
  }


  async open(): Promise<this> {
    this.depth += 1;
    if (this.depth > 1) {
      return this;
    }
    const stack = new AiLifetimes();
    try {
      for (const mount of this.mounts) {
        await stack.enter(mount.runtime);
      }
      await this.tools({ names: new Set(), every: true });
    } catch (error) {
      this.depth = 0;
      await stack.aclose();
      throw error;
    }
    this.stack = stack;
    return this;
  }

  async aclose(): Promise<void> {
    this.depth -= 1;
    if (this.depth <= 0 && this.stack !== null) {
      const stack = this.stack;
      this.depth = 0;
      this.stack = null;
      await stack.aclose();
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.aclose();
  }

  unasked(call: AiUnaskedCall): boolean {
    const located = this.locate(call.tool);
    return located !== null && located[0].runtime.unasked?.({ ...call, tool: located[1] }) === true;
  }


  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    const listed: AiToolSpec[] = [];
    for (const mount of this.mounts) {
      for (const spec of await mount.runtime.tools(this.translate(mount, enabled))) {
        const renamed = this.renamed(mount, spec);
        if (renamed !== null) {
          listed.push(renamed);
        }
      }
    }
    this.check(listed);
    return listed;
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    if (!call.enabled.names.has(call.tool)) {
      return denied("not_enabled", `${repr(call.tool)} is not enabled for this run`);
    }
    const located = this.locate(call.tool);
    if (located === null) {
      return denied("unknown_tool", `no tool named ${repr(call.tool)} runs here`);
    }
    const [mount, inner] = located;
    const routed: AiToolInvocation = Object.freeze({
      callId: call.callId,
      tool: inner,
      input: call.input,
      enabled: aiToolListOf([inner]),
      deadline: call.deadline,
      caller: call.caller,
      ...(call.signal ? { signal: call.signal } : {}),
      ...(call.jobs ? { jobs: call.jobs } : {}),
      ...(call.assignments ? { assignments: call.assignments } : {}),
      ...(call.delegates ? { delegates: call.delegates } : {}),
      ...(call.conversationId ? { conversationId: call.conversationId } : {}),
    });
    return mount.runtime.invoke(routed);
  }


  private locate(name: string): [AiToolMount, string] | null {
    const at = name.indexOf(SEPARATOR);
    if (at >= 0) {
      const prefix = name.slice(0, at);
      const rest = name.slice(at + SEPARATOR.length);
      const mount = this.direct.get(prefix);
      if (mount !== undefined && rest) {
        return [mount, rest];
      }
    }
    return null;
  }

  private translate(mount: AiToolMount, enabled: AiToolList): AiToolList {
    if (enabled.every) {
      return enabled;
    }
    const names: string[] = [];
    for (const name of enabled.names) {
      const located = this.locate(name);
      if (located !== null && located[0] === mount) {
        names.push(located[1]);
      }
    }
    return aiToolListOf(names);
  }

  private renamed(mount: AiToolMount, spec: AiToolSpec): AiToolSpec | null {
    const source = spec.source ?? mount.name;
    const parsed = AiToolSchema.safeParse({
      name: `${mount.name}${SEPARATOR}${spec.tool.name}`,
      description: spec.tool.description,
      inputSchema: spec.tool.inputSchema,
    });
    if (!parsed.success) {
      console.warn(`${mount.name}: tool ${repr(spec.tool.name)} is not offered: ${parsed.error.issues[0]?.message ?? ""}`);
      return null;
    }
    return aiToolSpecWith(spec, { tool: parsed.data, source });
  }

  private check(specs: readonly AiToolSpec[]): void {
    const seen = new Set<string>();
    for (const spec of specs) {
      const name = spec.tool.name;
      if (seen.has(name)) {
        throw new AiToolCompositionError(`two tools are named ${repr(name)}`);
      }
      seen.add(name);
    }
  }
}
