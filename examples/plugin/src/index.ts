import { HookDecisionKind, PluginCapability, definePlugin, registerHook } from "@agent-harness/plugin-sdk";

/** Plain-data options of the plugin row (`options` in the plugins file). */
export interface ExampleOptions {
  /** Text a `bash` command may not contain. Default: `rm -rf`. */
  readonly blockedText?: string;
}

const DEFAULT_BLOCKED_TEXT = "rm -rf";

/**
 * A minimal external plugin: a `pre_tool_use` gate that blocks one risky bash
 * pattern and leaves every other tool call alone. The host mounts the default
 * export; `inject` waits for the `hooks` service and `ctx.effect` undoes the
 * registration on disposal.
 */
export default definePlugin<ExampleOptions>({
  name: "example",
  inject: ["hooks"],
  capabilities: [PluginCapability.HooksGate],
  apply(ctx, options = {}) {
    const blockedText = options.blockedText ?? DEFAULT_BLOCKED_TEXT;
    const stop = registerHook(ctx, {
      id: "example-guard",
      event: "pre_tool_use",
      kind: "gate",
      matcher: "bash",
      handler: (payload) => {
        const input = payload["tool_input"];
        const command = typeof input === "object" && input !== null ? (input as { command?: unknown }).command : undefined;
        if (typeof command === "string" && command.includes(blockedText)) {
          return { decision: HookDecisionKind.Block, reason: `example plugin blocked "${blockedText}"` };
        }
        return undefined;
      },
    });
    ctx.effect(() => stop);
  },
});
