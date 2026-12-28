import type { AsyncLocalStorage } from "node:async_hooks";

import type { AiToolError, AiToolSpec, Context, IAiToolRuntime, IToolCall, IToolEntry } from "@agent-harness/plugin-sdk";
import { getToolBindings } from "./HostBindings";

export class ToolCallFailed extends Error {
  constructor(readonly error: AiToolError) {
    super(`${error.kind}/${error.code}: ${error.message}`);
    this.name = "ToolCallFailed";
  }
}

export function runtimeToolEntry(runtime: IAiToolRuntime, spec: AiToolSpec, extra: Partial<IToolEntry> = {}): IToolEntry {
  const name = spec.tool.name;
  return {
    description: spec.tool.description,
    access: spec.access === "read" ? "read" : "write",
    timeoutSeconds: spec.timeoutSeconds,
    inputSchema: spec.tool.inputSchema as Record<string, unknown>,
    ...(spec.outputSchema === null ? {} : { outputSchema: spec.outputSchema }),
    ...extra,
    async handler(input: Record<string, unknown>, call: IToolCall): Promise<unknown> {
      const { AiToolInvocationSchema, aiToolListOf } = getToolBindings();
      const outcome = await runtime.invoke(
        AiToolInvocationSchema.parse({
          callId: crypto.randomUUID(),
          tool: name,
          input,
          enabled: aiToolListOf([name]),
          signal: call.signal,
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

export async function registerRuntime(
  ctx: Context,
  runtime: IAiToolRuntime,
  prefix = "",
  extra: (tool: string) => Partial<IToolEntry> = () => ({}),
): Promise<string[]> {
  const { aiToolListEverything } = getToolBindings();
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
