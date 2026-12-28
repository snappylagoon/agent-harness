import "@agent-harness/host/PluginBindings";
import { expect, test } from "bun:test";
import { RegistryToolRuntime } from "@agent-harness/plugin-agent";
import { aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { Context, bootHarness } from "@agent-harness/kernel";
import assignments from "@agent-harness/plugin-tools/Assignments";
import delegates from "@agent-harness/plugin-tools/Delegates";
import agentTalk from "@agent-harness/plugin-tools/AgentTalk";
import delegateTalk from "@agent-harness/plugin-tools/DelegateTalk";
import { createTaskBoardAssignment, TaskBoardService } from "@agent-harness/plugin-task-board";
import { createTaskBoardDelegation } from "@agent-harness/plugin-task-board/Delegation";
import type { DelegatePrepareInput } from "@agent-harness/sessions/services";

// Both module paths remain public, including the legacy plugin names.
test.each([
  [assignments, delegates, "tools-assignments", "tools-delegates"],
  [agentTalk, delegateTalk, "agent-talk", "delegate-talk"],
] as const)("plugin names %s share their implementation", (current, legacy, currentName, legacyName) => {
  expect([current.name, legacy.name]).toEqual([currentName, legacyName]);
  expect(current.apply).toBe(legacy.apply);
});

test.each([
  ["@agent-harness/plugin-tools/Assignments", { assignments: [] }],
  ["@agent-harness/plugin-tools/Delegates", { delegates: [] }],
] as const)("%s mounts and unmounts without assignments", async (module, options) => {
  const kernel = await bootHarness({ plugins: [{ id: "work", module, options }] });
  try {
    expect(kernel.snapshot().plugins[0]?.status).toBe("active");
    await kernel.unmount("work");
    expect(kernel.root.tools.ids()).toEqual([]);
  } finally {
    await kernel.dispose();
  }
});

test("task-board lifecycle aliases share the same service instance", async () => {
  const ctx = new Context();
  try {
    const service = new TaskBoardService(ctx);
    expect(service.delegation).toBe(service.assignment);
    expect(createTaskBoardDelegation).toBe(createTaskBoardAssignment);
  } finally {
    await ctx.fiber.dispose();
  }
});

test.each([undefined, "owned-issue"])("assignment without an issue number keeps scoped rule (%s)", async (scopedIssueId) => {
  const lifecycle = createTaskBoardAssignment();
  const input = { issueNumber: undefined, scopedIssueId } as DelegatePrepareInput;
  if (scopedIssueId === undefined) {
    expect(await lifecycle.prepare(input)).toBeNull();
  } else {
    await expect(lifecycle.prepare(input)).rejects.toThrow("Scoped child requires its job-owned issue");
  }
});

test("subagents and delegates commands open the same client action", async () => {
  const kernel = await bootHarness({ plugins: [{ id: "debug", module: "@agent-harness/plugin-commands/Debug" }] });
  try {
    const current = kernel.root.commands.get("subagents");
    const legacy = kernel.root.commands.get("delegates");
    expect(current).toBeDefined();
    expect(current).toEqual(legacy);
  } finally {
    await kernel.dispose();
  }
});

test.each(["assignments", "delegates", "both"])("registry tools forward %s through both invocation aliases", async (key) => {
  const kernel = await bootHarness({ plugins: [] });
  const runner = {};
  let received: Record<string, unknown> | undefined;
  try {
    kernel.root.tools.register("probe", {
      description: "probe", access: "read",
      async handler(_input, call) { received = call.extras; return "ok"; },
    }, kernel.root);
    await new RegistryToolRuntime(kernel.root).invoke({
      callId: "call", tool: "probe", input: {}, enabled: aiToolListEverything(),
      ...(key === "both" ? { assignments: runner, delegates: {} } : { [key]: runner }),
    } as never);
    expect(received?.assignments).toBe(runner);
    expect(received?.delegates).toBe(runner);
  } finally {
    await kernel.dispose();
  }
});
