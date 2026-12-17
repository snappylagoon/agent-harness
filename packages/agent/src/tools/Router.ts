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

/**
 * `AiToolRouter`: one `IAiToolRuntime` over many, so the loop holds a single runtime and never learns where a tool runs.
 *
 * A tool can live in a function in this process (`LocalRuntime`) or on any MCP server (`McpRuntime`). The router mounts each under a name and merges them into one namespace:
 *
 *     new AiToolRouter([
 *       { name: "builtin", runtime: builtinTools(root) },                          // builtin___file_read
 *       { name: "github", runtime: new McpRuntime("github", http(url)) },          // github___get_file_contents
 *     ]);
 *
 * - **One naming rule: `mount___tool`**, three underscores, so a name in the enabled list means the same tool whichever
 *   runtime serves it.
 * - **A collision is refused when the router is opened**, not silently resolved: two mounts with one name is a
 *   composition error (`AiToolCompositionError`).
 * - **The enabled list is checked on every invoke**, before a connection is opened, and each runtime checks it and the
 *   input schema again against what it serves. A call to a tool never offered is `denied`.
 * - **The listing is the union** of each mount's enabled tools, in mount order, each spec carrying its `source`.
 * - **Dispatch** splits the name on its first `___`, finds the mount, strips the prefix and
 *   invokes.
 * - **Lifetime**: `await router.open()` opens every mount that has a lifetime, and `aclose()` closes them together;
 *   blocks nest (a count, as Python's re-entrant `async with`).
 */
export const SEPARATOR = "___";
const MOUNT = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

/** The mounts of a router cannot make one namespace. */
export class AiToolCompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiToolCompositionError";
  }
}

export type AiToolMount = {
  /** The namespace: its tools are `name___tool`. */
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

  // lifetime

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
      // the whole namespace, once: a collision is refused here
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

  /** The mount that serves the tool says whether the call needs no asking, under the tool's own name there. */
  unasked(call: AiUnaskedCall): boolean {
    const located = this.locate(call.tool);
    return located !== null && located[0].runtime.unasked?.({ ...call, tool: located[1] }) === true;
  }

  // the port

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
      // what the mount is asked for: only this call's own tool
      enabled: aiToolListOf([inner]),
      deadline: call.deadline,
      caller: call.caller,
      // the loop's live objects go on to the mount
      ...(call.signal ? { signal: call.signal } : {}),
      ...(call.jobs ? { jobs: call.jobs } : {}),
      ...(call.delegates ? { delegates: call.delegates } : {}),
      ...(call.conversationId ? { conversationId: call.conversationId } : {}),
    });
    return mount.runtime.invoke(routed);
  }

  // the namespace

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

  /** The enabled list as the mount's own names: what it lists, and invokes, is what the run enabled of it. */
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
      // a name the model cannot be offered (too long, odd characters)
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
