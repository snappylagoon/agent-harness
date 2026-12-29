import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CliHarness } from "@agent-harness/agent/harness/cli/Harness";
import { AiCliHost } from "@agent-harness/agent/harness/cli/Host";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { SKILLS_TOOL } from "@agent-harness/agent/tools/BuiltinNames";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { ClaudeCodeBinding } from "@agent-harness/harnesses/bindings/ClaudeCode";
import { PiBinding } from "@agent-harness/harnesses/bindings/Pi";
import { agentContext } from "./EngineSupport";
import { servicesOf } from "./harnessSupport";

const skill = AiSkillSchema.parse({ name: "pdf", description: "PDFs", template: "SECRET BODY", directory: "", loading: "on_demand" });

test.each([new ClaudeCodeBinding(), new PiBinding()])("$name offers our skills tool with native builtins and writes no skill directory", async (binding) => {
  const runtime = new LocalRuntime();
  runtime.tool({ name: SKILLS_TOOL, description: "Load skills", input: z.object({}), access: AiToolAccess.Read, run: () => "loaded" });
  const step = await servicesOf({ runtime });
  const context = { ...agentContext(), skills: [skill] };
  const host = new AiCliHost(binding, step, binding.codingTools, { context });
  expect(host.offers(SKILLS_TOOL)).toBe(true);
  await host.aclose();

  const stateDir = await mkdtemp(join(tmpdir(), "external-skills-"));
  const harness = new CliHarness(binding, { cwd: process.cwd(), stateDir, command: [process.execPath, "-e", "process.exit(0)", "--"], env: {}, deadline: 5 });
  harness.versionChecked = true;
  try {
    for await (const _signal of harness.signals(context, step)) { /* Drain the bounded fixture process. */ }
    const entries = await readdir(stateDir);
    expect(entries).not.toContain("skills");
    if (binding.name === "pi") {
      expect(entries).toContain("pi");
      expect(await readdir(join(stateDir, "pi"))).toContain("sessions");
    }
  } finally {
    await host.aclose();
    await rm(stateDir, { recursive: true, force: true });
  }
});
