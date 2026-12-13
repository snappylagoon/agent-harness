import { expect } from "bun:test";

import { chatSaid } from "../agent/EngineSupport";
import { steps } from "./Steps";
import type { SubAgentKind } from "./World";
import { World } from "./World";

// ── setting up sub-agents ────────────────────────────────────────────────────

const WHAT: Readonly<Record<SubAgentKind, string>> = {
  files: "Reads files in the working folder and reports what they say. Give it the file name and what to find.",
  notes: "Saves a note. Give it the exact text to save.",
  weather: "Looks up the current temperature in celsius for a city. Give it the city.",
};

function addSubAgent(world: World, name: string, kind: SubAgentKind): void {
  world.subAgents.push({ name, description: WHAT[kind], kind, script: [] });
}

function subAgent(world: World, name: string): World["subAgents"][number] {
  const found = world.subAgents.find((sub) => sub.name === name);
  if (found === undefined) {
    throw new Error(`no sub-agent called '${name}' was set up: ${world.subAgents.map((sub) => sub.name).join(", ") || "none"}`);
  }
  return found;
}

steps.step("a sub-agent {string} that can read the working folder", (world: World, name: string) => {
  addSubAgent(world, name, "files");
});

steps.step("a sub-agent {string} that can save notes", (world: World, name: string) => {
  addSubAgent(world, name, "notes");
});

steps.step("a sub-agent {string} that can check the weather", (world: World, name: string) => {
  addSubAgent(world, name, "weather");
});

steps.step("the sub-agent {string} has a budget of {int} step(s)", (world: World, name: string, count: number) => {
  subAgent(world, name).maxSteps = count;
});

steps.step("the sub-agent {string} is scripted to:", (world: World, name: string, rows: string[][]) => {
  const sub = subAgent(world, name);
  for (const [kind, first, second] of rows) {
    world.scriptInto(sub.script, kind ?? "", first ?? "", second ?? "", (tool) => tool);
  }
});

steps.step("building a lead with {int} sub-agents stacked under it", (world: World, levels: number) => {
  world.buildChain(levels);
});

// ── what the sub-agents did ──────────────────────────────────────────────────

steps.step("the lead called the sub-agent {string}", (world: World, name: string) => {
  const names = [...world.calls.values()].map((call) => call.name);
  expect(names.some((seen) => seen === name || seen.endsWith(`___${name}`))).toBe(true);
});

steps.step("the sub-agent {string} ran {int} time(s)", (world: World, name: string, count: number) => {
  expect(world.finished.filter((finish) => finish.delegate === name).length).toBe(count);
});

steps.step("the sub-agent {string} ended as {string}", (world: World, name: string, status: string) => {
  const found = world.finished.filter((finish) => finish.delegate === name);
  expect(found.length).toBeGreaterThan(0);
  expect<string>(found.at(-1)!.response.status).toBe(status);
});

steps.step("the sub-agent {string} ended as {string} or {string}", (world: World, name: string, first: string, second: string) => {
  const found = world.finished.filter((finish) => finish.delegate === name);
  expect(found.length).toBeGreaterThan(0);
  expect<string[]>([first, second]).toContain(found.at(-1)!.response.status);
});

steps.step("the sub-agent {string} spent tokens", (world: World, name: string) => {
  const found = world.finished.filter((finish) => finish.delegate === name);
  expect(found.length).toBeGreaterThan(0);
  const usage = found.at(-1)!.response.usage;
  expect(usage.inputTokens + usage.outputTokens).toBeGreaterThan(0);
});

steps.step("the sub-agent {string} saw only its task", (world: World, name: string) => {
  const requests = world.subGenerators.get(name)?.requests ?? [];
  expect(requests.length).toBeGreaterThan(0);
  expect(chatSaid(requests[0]!)).toHaveLength(1);
});

steps.step("building it succeeds", (world: World) => {
  expect(world.buildError?.message ?? null).toBeNull();
});
