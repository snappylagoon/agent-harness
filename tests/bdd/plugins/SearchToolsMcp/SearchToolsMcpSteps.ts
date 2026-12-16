import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { builtAgent, StaticAgentSource } from "@agent-harness/sessions/Agents";
import type { IAgentSource } from "@agent-harness/sessions/Agents";
import { graphKind } from "@agent-harness/sessions/graphs/index";
import { StepRegistry } from "../../Gherkin";
import { MemoryWorld, memorySteps } from "../Memory/MemorySteps";

const REPO = resolve(import.meta.dir, "../../../..").replaceAll("\\", "/");
const STUB_MCP = `${REPO}/tests/bdd/plugins/Harnesses/StubCliMcp.ts`;

type Listed = { readonly name: string; readonly modes: readonly string[] | null };
type Report = {
  readonly tools: readonly Listed[];
  readonly results: readonly { readonly tool: string; readonly error: boolean; readonly text: string }[];
};

/** A scenario of the memory world whose agent can run on a CLI harness that talks MCP to the tools it is served. */
export class SearchMcpWorld extends MemoryWorld {
  override fill(text: string): string {
    return super.fill(text.replaceAll("$STUBMCP", STUB_MCP));
  }

  /** As the memory world's, but a CLI harness runs its own loop: the session's graph is for our own harness only. */
  override agentSource(): IAgentSource {
    return new StaticAgentSource(async (_session, config, commit) => {
      const own = this.plan.harness === INTERNAL_HARNESS_NAME;
      const graph = own ? (graphKind("chat")?.graphFor?.(config) ?? null) : null;
      const agent = await this.agentFor(this.plan, { commit, graph, settings: { operations: this.operations } as never });
      agent.onEvent((event) => this.between(event));
      return builtAgent(agent, { definition: this.access === null ? {} : { memory_access: this.access } });
    });
  }

  /** What a step put back (the console), when the scenario ends. */
  readonly restores: (() => void)[] = [];

  override async dispose(): Promise<void> {
    for (const restore of this.restores.splice(0)) {
      restore();
    }
    await super.dispose();
  }

  /** What the CLI printed as its answer: the tools it listed over MCP and what each call returned. */
  report(): Report {
    const last = this.outputs[this.outputs.length - 1];
    if (last === undefined) {
      throw new Error("no turn ran");
    }
    return JSON.parse(aiAgentResponseOutputText(last.response) ?? "{}") as Report;
  }

  /** The JSON a tool result carries after its lead. */
  resultOf(call: number): Record<string, unknown> {
    const text = this.report().results[call - 1]?.text ?? "";
    return JSON.parse(text.slice(text.indexOf("\n\n") + 2)) as Record<string, unknown>;
  }
}

export const searchMcpSteps = new StepRegistry<SearchMcpWorld>();
searchMcpSteps.use(memorySteps as unknown as StepRegistry<SearchMcpWorld>);
const steps = searchMcpSteps;

steps.step("the claude CLI is the MCP stub, which calls:", (world: SearchMcpWorld, calls: string) => {
  // a file, not an argument: a command line cannot carry JSON on every platform
  mkdirSync(world.path("."), { recursive: true });
  writeFileSync(world.path("calls.json"), JSON.stringify(JSON.parse(world.fill(calls))));
  world.extraRows.push({
    id: "claude",
    module: `${REPO}/packages/plugin-harnesses/src/ClaudeCode.ts`,
    options: { allowAmbientLogin: true, command: ["bun", STUB_MCP, world.path("calls.json").replaceAll("\\", "/")] },
  });
});

steps.step("the tools plugin is mounted with the embedding {string}", async (world: SearchMcpWorld, embedding: string) => {
  await world.useEmbedder(embedding === "none" ? null : embedding);
  world.extraRows.push({
    id: "memory",
    module: `${REPO}/packages/plugin-tools/src/Memory.ts`,
    options: { tenant: `main-${world.tenant}` },
  });
});

steps.step("the CLI listed the search tools {string}", (world: SearchMcpWorld, names: string) => {
  const listed = world.report().tools.map((tool) => tool.name).filter((name) => /^(memory$|session_)/.test(name)).sort();
  expect(listed.join(", ")).toBe(names.split(",").map((one) => one.trim()).sort().join(", "));
});

steps.step("the CLI saw the modes {string} on the tool {string}", (world: SearchMcpWorld, modes: string, tool: string) => {
  expect((world.report().tools.find((one) => one.name === tool)?.modes ?? []).join(", ")).toBe(modes);
});

steps.step("the CLI's call number {int} succeeded", (world: SearchMcpWorld, call: number) => {
  const result = world.report().results[call - 1];
  expect(result?.error, result?.text).toBe(false);
});

steps.step("the CLI's call number {int} failed saying {string}", (world: SearchMcpWorld, call: number, part: string) => {
  const result = world.report().results[call - 1];
  expect(result?.error).toBe(true);
  expect(result?.text).toContain(part);
});

steps.step("the CLI's call number {int} named the session {string}", (world: SearchMcpWorld, call: number, name: string) => {
  expect(world.report().results[call - 1]?.text).toContain(world.sessionOf(name).id);
});

steps.step("the CLI's call number {int} did not name the session {string}", (world: SearchMcpWorld, call: number, name: string) => {
  expect(world.report().results[call - 1]?.text).not.toContain(world.sessionOf(name).id);
});

steps.step("the CLI's call number {int} found {int} facts", (world: SearchMcpWorld, call: number, count: number) => {
  expect((world.resultOf(call)["facts"] as unknown[]).length).toBe(count);
});

steps.step("the CLI's call number {int} found {int} hits", (world: SearchMcpWorld, call: number, count: number) => {
  expect((world.resultOf(call)["hits"] as unknown[]).length).toBe(count);
});

// ── the startup log ──

const logged = new WeakMap<SearchMcpWorld, string[]>();

steps.step("the startup log is collected", (world: SearchMcpWorld) => {
  const lines: string[] = [];
  logged.set(world, lines);
  const original = console.info;
  console.info = (...args: unknown[]): void => void lines.push(args.map(String).join(" "));
  world.restores.push(() => {
    console.info = original;
  });
});

steps.step("the startup log names the embedding mode {string} once", (world: SearchMcpWorld, mode: string) => {
  const mentions = (logged.get(world) ?? []).filter((line) => line.startsWith("tools-memory: embedding "));
  expect(mentions).toHaveLength(1);
  expect(mentions[0]).toContain(`embedding ${mode}`);
});
