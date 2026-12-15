import type { AsyncLocalStorage } from "node:async_hooks";

import type { Context, IToolCall, IToolEntry } from "@agent-harness/kernel";

import { AiToolInvocationSchema, aiToolListEverything, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolError, AiToolSpec, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";

/** What a handler throws when the runtime answers `failed`: the runtime's own error, kind and code kept. */
export class ToolCallFailed extends Error {
  constructor(readonly error: AiToolError) {
    super(`${error.kind}/${error.code}: ${error.message}`);
    this.name = "ToolCallFailed";
  }
}

/** The registry entry of one tool of `runtime`: its handler calls the runtime under the tool's own name. */
export function runtimeToolEntry(runtime: IAiToolRuntime, spec: AiToolSpec, extra: Partial<IToolEntry> = {}): IToolEntry {
  const name = spec.tool.name;
  return {
    description: spec.tool.description,
    access: spec.access === "read" ? "read" : "write",
    inputSchema: spec.tool.inputSchema as Record<string, unknown>,
    ...(spec.outputSchema === null ? {} : { outputSchema: spec.outputSchema }),
    ...extra,
    // The runtime keeps its own tool name; a prefix is only the registry's.
    async handler(input: Record<string, unknown>, call: IToolCall): Promise<unknown> {
      const outcome = await runtime.invoke(
        AiToolInvocationSchema.parse({
          callId: crypto.randomUUID(),
          tool: name,
          input,
          enabled: aiToolListOf([name]),
          signal: call.signal,
          // the loop's live objects (a delegate runner, a job host, the caller) go on to the runtime that serves the tool
          ...(call.extras ?? {}),
        }),
      );
      if (outcome.kind === "failed") {
        throw new ToolCallFailed(outcome.error);
      }
      return outcome.kind === "completed" ? outcome.output : outcome;
    },
  };
}

/**
 * Register every tool of an existing runtime in the `tools` registry for the life of `ctx`. The runtime is opened first and
 * closed on disposal. `prefix` goes before each registry id (the runtime still sees its own names). `extra` adds fields to the
 * entry of a tool by its own name (the file tools' `workspace`).
 */
export async function registerRuntime(
  ctx: Context,
  runtime: IAiToolRuntime,
  prefix = "",
  extra: (tool: string) => Partial<IToolEntry> = () => ({}),
): Promise<string[]> {
  await runtime.open?.();
  ctx.effect(() => () => void runtime.aclose?.());
  const ids: string[] = [];
  for (const spec of await runtime.tools(aiToolListEverything())) {
    const id = `${prefix}${spec.tool.name}`;
    ctx.tools.register(id, runtimeToolEntry(runtime, spec, extra(spec.tool.name)), ctx);
    ids.push(id);
  }
  return ids;
}

/** `runtime`, with each call run in the scope of its conversation id (what `open` reads to find the turn's unit). */
export function inConversation(runtime: IAiToolRuntime, scope: AsyncLocalStorage<string | null | undefined>): IAiToolRuntime {
  return {
    ...(runtime.name === undefined ? {} : { name: runtime.name }),
    ...(runtime.offersOwn === undefined ? {} : { offersOwn: runtime.offersOwn }),
    tools: (enabled) => runtime.tools(enabled),
    invoke: (call) => scope.run(call.conversationId, () => runtime.invoke(call)),
    ...(runtime.unasked === undefined ? {} : { unasked: (call) => runtime.unasked!(call) }),
    ...(runtime.open === undefined ? {} : { open: () => runtime.open!() }),
    ...(runtime.aclose === undefined ? {} : { aclose: () => runtime.aclose!() }),
  };
}
