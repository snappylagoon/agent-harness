import { expect, test } from "bun:test";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { bootHarness } from "@agent-harness/kernel";
import { RegistryToolRuntime } from "@agent-harness/plugin-agent";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";

// A tool keeps its own time limit when a plugin serves it to the agent.
// A lost limit falls back to 30 s and cuts a steered background job to 1 s.
test("a built-in tool keeps its time limit through the tool registry", async () => {
  const kernel = await bootHarness({ plugins: [] });
  const ctx = kernel.root;
  try {
    const own = builtinTools(process.cwd());
    const given = (await own.tools(aiToolListEverything())).find((spec) => spec.tool.name === "bash");
    await registerRuntime(ctx, own);
    const served = (await new RegistryToolRuntime(ctx).tools(aiToolListEverything())).find((spec) => spec.tool.name === "bash");
    expect(given?.timeoutSeconds).toBeGreaterThan(30);
    expect(served?.timeoutSeconds).toBe(given?.timeoutSeconds);
  } finally {
    await kernel.dispose();
  }
});
