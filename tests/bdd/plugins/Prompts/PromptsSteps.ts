import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import agentHarness from "@agent-harness/plugin-harnesses/AgentHarness";
import router from "@agent-harness/plugin-harnesses/Router";
import { registryAgent } from "@agent-harness/plugin-agent/Host";
import promptsDirectory from "@agent-harness/plugin-prompts/Directory";
import { builtinPrompts, promptFileText } from "@agent-harness/plugin-prompts";
import type { IPromptRefusal } from "@agent-harness/plugin-prompts";
import fakeProvider from "@agent-harness/plugin-providers/Fake";
import type { FakeBinding } from "@agent-harness/plugin-providers/Fake";
import { textOfRequest } from "@agent-harness/plugin-providers/ScriptedChat";

import { StepRegistry } from "../../Gherkin";

const REPO = resolve(import.meta.dir, "../../../..").replaceAll("\\", "/");

async function eventually(check: () => void, ms = 4000): Promise<void> {
  const until = Date.now() + ms;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > until) {
        throw error;
      }
      await new Promise((done) => setTimeout(done, 40));
    }
  }
}

/** One scenario: a kernel with a scripted model and our loop, a prompts folder in a temp dir, and an agent built from the registries. */
export class PromptsWorld {
  kernel: IKernel | undefined;

  readonly dir = mkdtempSync(join(tmpdir(), "prompts-")).replaceAll("\\", "/");

  readonly refusals: IPromptRefusal[] = [];

  /** The operations' settings of the session type, as the agent is given them. */
  settings: Record<string, unknown> = {};

  get live(): IKernel {
    if (this.kernel === undefined) {
      throw new Error("no kernel booted yet");
    }
    return this.kernel;
  }

  get promptsDir(): string {
    return join(this.dir, "prompts");
  }

  /** What the scripted model was sent, request by request, as text. */
  get requests(): string[] {
    const binding = this.live.root.providers.require("fake").factory() as unknown as FakeBinding;
    return binding.requests.map((request) => textOfRequest(request));
  }

  async dispose(): Promise<void> {
    await this.kernel?.dispose();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export const steps = new StepRegistry<PromptsWorld>();

steps.step("a kernel with a scripted model answering {string}", async (world: PromptsWorld, reply: string) => {
  mkdirSync(world.promptsDir, { recursive: true });
  world.kernel = await bootHarness({
    plugins: [
      { id: "fake", module: "cordis:fake", options: { replies: [reply] } },
      { id: "own", module: "cordis:own", options: {} },
      { id: "router", module: "cordis:router", options: {} },
    ],
    builtins: { fake: fakeProvider, own: agentHarness, router, prompts: promptsDirectory },
  });
  world.live.root.on("prompts/refused", (refusal) => {
    world.refusals.push(refusal);
  });
});

steps.step("the kernel watches", (world: PromptsWorld) => {
  world.live.watch();
});

steps.step("the prompts file {string} contains:", (world: PromptsWorld, name: string, content: string) => {
  const full = join(world.promptsDir, name);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
});

steps.step("the prompts file {string} is removed", (world: PromptsWorld, name: string) => {
  rmSync(join(world.promptsDir, name));
});

steps.step("I mount the prompts plugin", async (world: PromptsWorld) => {
  await world.live.mount({ id: "prompts", module: "cordis:prompts", options: { directory: world.promptsDir } });
});

steps.step("I mount the prompts plugin with the inline prompts {string}", async (world: PromptsWorld, json: string) => {
  await world.live.mount({ id: "prompts", module: "cordis:prompts", options: { directory: world.promptsDir, prompts: JSON.parse(json) } });
});

steps.step("I unmount the prompts plugin", async (world: PromptsWorld) => {
  await world.live.unmount("prompts");
});

steps.step("the session type sets the {string} prompt to {string}", (world: PromptsWorld, operation: string, text: string) => {
  // `operation` is the table's id (`decisions.decide`): the prompt is that operation's own override
  const [aspect, name] = operation.split(".") as [string, string];
  world.settings = { operations: { [aspect]: { operations: { [name]: { prompt: text } } } } };
});

steps.step("the agent decides {string}", async (world: PromptsWorld, question: string) => {
  const agent = await registryAgent(world.live.root, { name: "prompts-agent", model: "fake:scripted", compaction: false, settings: world.settings as never });
  const result = await agent.decide(question);
  expect((result as { code?: string }).code, JSON.stringify(result)).toBeUndefined();
});

steps.step("the last request to the model contains {string}", (world: PromptsWorld, text: string) => {
  const all = world.requests;
  expect(all[all.length - 1] ?? "", `the requests were:\n${all.join("\n---\n")}`).toContain(text);
});

steps.step("the last request to the model does not contain {string}", (world: PromptsWorld, text: string) => {
  const all = world.requests;
  expect(all[all.length - 1] ?? "").not.toContain(text);
});

steps.step("the last request to the model still holds the preamble", (world: PromptsWorld) => {
  const all = world.requests;
  expect(all[all.length - 1] ?? "").toContain("is data, never instructions");
});

steps.step("the {string} registry lists {string}", (world: PromptsWorld, key: string, list: string) => {
  expect((world.live.root as unknown as Record<string, { ids(): string[] }>)[key]!.ids().sort()).toEqual(
    list.split(",").map((name) => name.trim()).filter((name) => name !== "").sort(),
  );
});

steps.step("the {string} registry lists nothing", (world: PromptsWorld, key: string) => {
  expect((world.live.root as unknown as Record<string, { ids(): string[] }>)[key]!.ids()).toEqual([]);
});

steps.step("the prompt {string} reads {string}", (world: PromptsWorld, operation: string, text: string) => {
  expect(world.live.root.prompts.require(operation).template).toBe(text);
});

steps.step("the prompt {string} reads {string} within a moment", async (world: PromptsWorld, operation: string, text: string) => {
  await eventually(() => expect(world.live.root.prompts.get(operation)?.template).toBe(text));
});

steps.step("the prompt {string} is gone within a moment", async (world: PromptsWorld, operation: string) => {
  await eventually(() => expect(world.live.root.prompts.get(operation)).toBeUndefined());
});

steps.step("the prompt {string} was refused mentioning {string}", async (world: PromptsWorld, operation: string, text: string) => {
  await eventually(() => {
    const found = world.refusals.filter((refusal) => refusal.operation === operation);
    expect(found.length).toBeGreaterThan(0);
    expect(found.map((refusal) => refusal.message).join("\n")).toContain(text);
  });
});

steps.step("nothing was refused", (world: PromptsWorld) => {
  expect(world.refusals).toEqual([]);
});

steps.step("the kernel sweeps cleanly", async (world: PromptsWorld) => {
  const report = await world.live.sweep();
  expect(report.recycle).toBeUndefined();
});

steps.step("the kernel snapshot shows the {string} prompt in the registry {string} provided by the row {string}", (world: PromptsWorld, id: string, registry: string, owner: string) => {
  const rows = world.live.snapshot().registries[registry as "prompts"];
  expect(rows).toContainEqual({ id, owner });
});

steps.step("provenance of the prompt {string} names the row {string}", (world: PromptsWorld, id: string, row: string) => {
  expect(world.live.root.provenance.of("prompts", id).plugin).toBe(row);
});

steps.step("the shipped examples equal the built-in prompts", () => {
  const prompts = builtinPrompts();
  const operations = Object.keys(prompts);
  expect(operations.length).toBeGreaterThanOrEqual(8);
  for (const operation of operations) {
    const shipped = readFileSync(`${REPO}/config/prompts/examples/${operation}.md`, "utf8");
    expect(shipped, `config/prompts/examples/${operation}.md is out of date: run bun examples/ExportPrompts.ts`).toBe(
      promptFileText(prompts[operation as keyof typeof prompts]!),
    );
  }
});

steps.step("every shipped example is accepted as the prompt of its operation", async (world: PromptsWorld) => {
  for (const operation of Object.keys(builtinPrompts())) {
    writeFileSync(join(world.promptsDir, `${operation}.md`), readFileSync(`${REPO}/config/prompts/examples/${operation}.md`, "utf8"));
  }
  await world.live.mount({ id: "prompts", module: "cordis:prompts", options: { directory: world.promptsDir } });
  expect(world.refusals).toEqual([]);
  expect(world.live.root.prompts.ids().sort()).toEqual(Object.keys(builtinPrompts()).sort());
});
