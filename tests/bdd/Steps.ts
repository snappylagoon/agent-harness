import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { AiHarnessRegistry } from "@agent-harness/agent/harness/index";
import { registerHarnesses } from "@agent-harness/harnesses";
import { StepRegistry } from "./Gherkin";
import { PROVIDERS, World, harnessNamed } from "./World";

export const steps = new StepRegistry<World>();

// ── the agent ────────────────────────────────────────────────────────────────

steps.step("an agent on the {string} harness using the {string} provider", (world: World, harness: string, provider: string) => {
  expect(Object.keys(PROVIDERS)).toContain(provider);
  world.harnessKey = harness;
  world.providerKey = provider;
});

steps.step("the {string} tool is available", (world: World, name: string) => {
  world.localTools.add(name);
});

steps.step("the working folder's file tools are available", (world: World) => {
  world.fileTools = true;
});

steps.step("the agent may use the harness's own read-only tools", (world: World) => {
  expect(["claude_code", "pi"]).toContain(world.harnessKey);
  world.ownReadTools = true;
});

steps.step("a working folder with a file {string} containing:", (world: World, name: string, content: string) => {
  world.writeFile(name, `${content}\n`);
});

steps.step("a person who will approve every action", (world: World) => {
  world.approval = "approve";
});

steps.step("a person who will refuse every action", (world: World) => {
  world.approval = "refuse";
});

steps.step("nobody who can approve", (world: World) => {
  world.approval = "nobody";
});

steps.step("a budget of {int} step(s)", (world: World, count: number) => {
  world.budget.maxSteps = count;
});

steps.step("a scripted model that:", (world: World, rows: string[][]) => {
  for (const [kind, first, second] of rows) {
    world.scriptRow(kind ?? "", first ?? "", second ?? "");
  }
});

// ── asking ───────────────────────────────────────────────────────────────────

steps.step("I ask {string}", async (world: World, prompt: string) => {
  await world.ask(prompt);
});

steps.step("I then ask {string}", async (world: World, prompt: string) => {
  await world.ask(prompt, { continuing: true });
});

// ── what the turn did ────────────────────────────────────────────────────────

steps.step("the turn completes", (world: World) => {
  expect(world.error?.message ?? null).toBeNull();
  expect({ status: world.last.status, reason: world.last.reason }).toEqual({ status: "completed", reason: null });
});

steps.step("the turn ends as {string}", (world: World, status: string) => {
  expect<string>(world.last.status).toBe(status);
});

steps.step("the turn ends as {string} or {string}", (world: World, first: string, second: string) => {
  expect<string[]>([first, second]).toContain(world.last.status);
});

steps.step("the turn is not exhausted by anything but its budget", (world: World) => {
  expect(world.last.status).toBe("exhausted");
  expect(world.last.exhaustedBy).not.toBeNull();
});

steps.step("the answer mentions {string}", (world: World, text: string) => {
  expect(world.answerText.toLowerCase()).toContain(text.toLowerCase());
});

steps.step("the answer does not mention {string}", (world: World, text: string) => {
  expect(world.answerText.toLowerCase()).not.toContain(text.toLowerCase());
});

steps.step("tokens were counted", (world: World) => {
  expect(world.last.usage.inputTokens + world.last.usage.outputTokens).toBeGreaterThan(0);
});

// ── tools ────────────────────────────────────────────────────────────────────

const named = (seen: string, name: string): boolean => seen === name || seen.endsWith(`___${name}`);

const called = (world: World, name: string): { name: string; state: string }[] =>
  [...world.calls.values()].filter((call) => named(call.name, name));

steps.step("the {string} tool was called", (world: World, name: string) => {
  expect(called(world, name).length).toBeGreaterThan(0);
});

steps.step("the {string} tool was called {int} time(s)", (world: World, name: string, count: number) => {
  expect(called(world, name).length).toBe(count);
});

steps.step("the {string} tool was not called", (world: World, name: string) => {
  expect(called(world, name)).toEqual([]);
});

steps.step("a {string} call ended as {string}", (world: World, name: string, state: string) => {
  expect(called(world, name).map((call) => call.state)).toContain(state);
});

steps.step("the person was asked about {string}", (world: World, name: string) => {
  expect(world.asked.map((ask) => ask.tool).some((tool) => named(tool, name))).toBe(true);
});

steps.step("the person was asked {int} time(s)", (world: World, count: number) => {
  expect(world.asked.length).toBe(count);
});

steps.step("the note {string} was saved", (world: World, text: string) => {
  expect(world.saved).toContain(text);
});

steps.step("nothing was saved", (world: World) => {
  expect(world.saved).toEqual([]);
});

// ── events ───────────────────────────────────────────────────────────────────

steps.step("the events run from {string} to {string}", (world: World, first: string, last: string) => {
  const kinds = world.events.map((event) => event.kind);
  expect<string | undefined>(kinds[0]).toBe(first);
  expect<string | undefined>(kinds.at(-1)).toBe(last);
});

steps.step("the events are numbered one after another", (world: World) => {
  expect(world.events.map((event) => event.seq)).toEqual(world.events.map((_event, index) => index + 1));
});

steps.step("the events include {string}", (world: World, kind: string) => {
  expect<string[]>(world.events.map((event) => event.kind)).toContain(kind);
});

// ── the registry ─────────────────────────────────────────────────────────────

steps.step("a registry with the coding CLIs registered", (world: World) => {
  world.registry = registerHarnesses(AiHarnessRegistry.default());
});

steps.step("the registered harnesses are {string}", (world: World, names: string) => {
  expect(world.registry?.names()).toEqual(names.split(",").map((name) => harnessNamed(name.trim())));
});

steps.step("I build the harness {string}", (world: World, name: string) => {
  try {
    world.built = { harness: world.registry!.build(harnessNamed(name), { cwd: world.work }), error: null };
  } catch (error) {
    world.built = { harness: null, error: error as Error };
  }
});

steps.step("it is our own loop", (world: World) => {
  expect(world.built?.error).toBeNull();
  expect(world.built?.harness).toBeNull();
});

steps.step("it is a coding CLI that needs a filesystem", (world: World) => {
  expect(world.built?.error).toBeNull();
  expect(world.built?.harness?.capabilities.needs).toContain("filesystem");
});

steps.step("building it fails saying {string}", (world: World, text: string) => {
  expect((world.built?.error ?? world.buildError)?.message).toContain(text);
});

// ── sessions, in separate processes ──────────────────────────────────────────

function sessionProcess(world: World, phase: "first" | "resume", prompt: string): void {
  const script = join(import.meta.dir, "..", "..", "examples", "LiveSession.ts");
  const result = spawnSync(
    "bun",
    [script, phase, world.model, world.sessionDb, ...(phase === "resume" ? [world.sessionId] : [])],
    {
      env: { ...process.env, HARNESS: world.harnessName, PROMPT: prompt, WORK: world.work },
      encoding: "utf8",
      timeout: 170_000,
    },
  );
  const out = `${result.stdout}${result.stderr}`;
  world.sessionOutput.push(out);
  expect(result.status, out).toBe(0);
  const id = /SESSION_ID=(\S+)/.exec(out)?.[1];
  expect(id, out).toBeDefined();
  world.sessionId = id!;
}

steps.step("process one runs a session turn asking {string}", (world: World, prompt: string) => {
  sessionProcess(world, "first", prompt);
});

steps.step("a new process continues that session asking {string}", (world: World, prompt: string) => {
  sessionProcess(world, "resume", prompt);
});

steps.step("the session's turns are on the same timeline, the second at depth {int}", (world: World, depth: number) => {
  expect(world.sessionOutput.at(-1)).toContain(`depth=${depth}`);
  expect(world.sessionOutput.at(-1)).toContain("state=final_answer");
});

steps.step("the session's last answer mentions {string}", (world: World, text: string) => {
  const answer = /answer: (.*)/.exec(world.sessionOutput.at(-1) ?? "")?.[1] ?? "";
  expect(answer.toLowerCase()).toContain(text.toLowerCase());
});
