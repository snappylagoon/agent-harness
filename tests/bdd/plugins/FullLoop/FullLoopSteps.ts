import { expect } from "bun:test";
import { BuiltinTool } from "@agent-harness/agent";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import type { IProvenanceRecord } from "@agent-harness/kernel";
import { registryAgent } from "@agent-harness/plugin-agent/Host";
import type { IRegistryAgentSpec, IRegistryCompaction } from "@agent-harness/plugin-agent/Host";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { TraceKind, buildSessionTrace } from "@agent-harness/plugin-trace/Builder";
import type { ISessionTrace, ITraceNode } from "@agent-harness/plugin-trace/Builder";
import { renderSessionTrace } from "@agent-harness/plugin-trace/Render";
import { readProvenance } from "@agent-harness/plugin-trace/Archive";
import type { AiDelegate } from "@agent-harness/agent/Delegates";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiMessage } from "@agent-harness/core/Messages";
import { aiMessageText } from "@agent-harness/core/Messages";
import { INTERNAL_HARNESS_NAME } from "@agent-harness/agent/harness/Internal";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import type { IAgentSource } from "@agent-harness/sessions/Agents";
import { answerApproval, listPendingApprovals } from "@agent-harness/sessions/services/SessionApprovals";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import type { GenerateOutput } from "@agent-harness/sessions/services/SessionGeneration";
import { sessionTurnStateTerminal } from "@agent-harness/sessions/records";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { seedSession } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";
import { EndToEndWorld, endToEndSteps } from "../EndToEnd/EndToEndSteps";

const REPO_PLUGINS = resolve(import.meta.dir, "../../../../packages").replaceAll("\\", "/");

/** A feature says `<own>` for our own loop, whatever it is called. */
function named(text: string): string {
  return text.replaceAll("<own>", INTERNAL_HARNESS_NAME);
}

const names = (list: string): string[] => list.split(",").map((one) => one.trim()).filter((one) => one !== "");

/** What a person asked the agent of a session to be, kept as data: the agent is built again from the registries at every turn. */
export interface IAgentPlan {
  harness: string;
  model: string;
  /** Registry tool ids the agent may use; null: all that are mounted. */
  tools: string[] | null;
  /** Whether the agent has a person of its own that approves every ask. */
  approves: boolean;
  /** The person's answer to an ask when `approves`: true (the default) allows it. */
  allows?: boolean;
  /** Sub-agents: name, the model it runs on and the tools it may use. Each asks nobody of its own. */
  delegates: { name: string; model: string; tools: string[] }[];
  /** How the agent keeps its conversation inside its model's window; undefined: the registry agent's default. */
  compaction?: IRegistryCompaction | false;
}

/** A hook run by an event of the loop, between two iterations: what a scenario does to the plugins while a turn is under way. */
interface ILoopHook {
  readonly tool: string;
  readonly act: () => Promise<void>;
  done: boolean;
}

/** One scenario: a kernel from a plugins file, agents built from its registries, sessions on its storage seam, and the trace of them. */
export class FullLoopWorld extends EndToEndWorld {
  readonly agentEvents: AiAgentEvent[] = [];

  response: AiAgentResponse | undefined;

  readonly hooks: ILoopHook[] = [];

  readonly plan: IAgentPlan = { harness: INTERNAL_HARNESS_NAME, model: "fake:scripted", tools: null, approves: true, delegates: [] };

  readonly caller = AiCallerSchema.parse({ id: "ann" });

  /** The scripted providers of the standard plugins: provider id to its replies. */
  readonly providers = new Map<string, unknown[]>();

  /** The cards of the scripted models: provider id to its context window and largest reply. */
  readonly cards = new Map<string, { contextTokens: number; outputTokens: number }>();

  /** More rows for the plugins file, beside the standard ones. */
  readonly extraRows: Record<string, unknown>[] = [];

  host: IHost | undefined;

  uow: ISessionUnitOfWork | undefined;

  env: SessionEnv | undefined;

  sessionId: string | undefined;

  running: Promise<GenerateOutput> | undefined;

  outputs: GenerateOutput[] = [];

  trace: ISessionTrace | undefined;

  rendered = "";

  get archiveDir(): string {
    return this.path("archive");
  }

  /** The agent of a plan, built from the registries as they are now. */
  async agentFor(plan: IAgentPlan, extra: Partial<IRegistryAgentSpec> = {}): Promise<Awaited<ReturnType<typeof registryAgent>>> {
    const root = this.live.root;
    const delegates: AiDelegate[] = [];
    for (const one of plan.delegates) {
      delegates.push({
        name: one.name,
        description: `${one.name} does its part of the work.`,
        agent: await registryAgent(root, { name: one.name, model: one.model, tools: one.tools, approver: null }),
        // a session host runs a delegate on its lead's model unless the lead's call names another: the lead may name any model here, as the scenarios do
        validateModel: async () => null,
      });
    }
    return await registryAgent(root, {
      name: "worker",
      model: plan.model,
      harness: plan.harness,
      instructions: "Be brief.",
      ...(plan.tools === null ? {} : { tools: plan.tools }),
      ...(plan.approves ? { approver: async () => plan.allows !== false } : {}),
      delegates,
      ...(plan.compaction === undefined ? {} : { compaction: plan.compaction }),
      ...extra,
    });
  }

  /** Hooks fire after a tool's result is on the record, before the next model call: the loop is between two iterations. */
  protected async between(event: AiAgentEvent): Promise<void> {
    this.agentEvents.push(event);
    if (event.kind !== "tool.result") {
      return;
    }
    for (const hook of this.hooks) {
      if (!hook.done && hook.tool === event.call.name) {
        hook.done = true;
        await hook.act();
      }
    }
  }

  async runAgent(prompt: string): Promise<void> {
    const agent = await this.agentFor(this.plan);
    agent.onEvent((event) => this.between(event));
    this.response = await agent.request(prompt, { caller: this.caller });
  }

  /** Where a turn's agent comes from: built per turn from the registries, by the scenario's plan. */
  agentSource(): IAgentSource {
    return new StaticAgentSource(async (_session, _config, commit) => {
      const agent = await this.agentFor(this.plan, { commit });
      agent.onEvent((event) => this.between(event));
      return agent;
    });
  }

  /** What a world adds to the host it opens (a screen, a search timeout ...). */
  hostOptions(): Partial<HostOptions> {
    return {};
  }

  /** The host of the booted kernel, and the environment sessions run in: its unit of work, its members live from the registries and seams. */
  async openEnv(): Promise<SessionEnv> {
    await this.host?.dispose();
    this.host = await createHost({
      kernel: this.live,
      worker: "test",
      agents: this.agentSource(),
      polling: { heartbeatSeconds: 0 },
      trace: { directory: this.path("archive/traces"), flushSeconds: 0.05 },
      // the worlds make their own session types
      seedSessionTypes: false,
      ...this.hostOptions(),
    });
    this.env = await this.host.env();
    this.uow = this.env.uow;
    return this.env;
  }

  override async dispose(): Promise<void> {
    await this.host?.dispose();
    await super.dispose();
  }

  get sessionEnv(): SessionEnv {
    if (this.env === undefined) {
      throw new Error("no session environment: add 'When I open a session on the storage seam'");
    }
    return this.env;
  }

  async openSession(): Promise<void> {
    const env = await this.openEnv();
    const seeded = await seedSession(env.uow, { ownerId: this.caller.id, agentRef: "worker" });
    await env.uow.commit();
    this.sessionId = seeded.session.id;
  }

  send(prompt: string): Promise<GenerateOutput> {
    const sent = generate(this.sessionEnv, { caller: this.caller, sessionId: this.sessionId!, message: prompt });
    return Promise.resolve(sent);
  }

  provenanceOf = (turnId: string): readonly IProvenanceRecord[] => readProvenance(this.archiveDir, turnId);

  async explain(): Promise<ISessionTrace> {
    const build = () => buildSessionTrace({ env: this.sessionEnv, caller: this.caller, provenanceOf: this.provenanceOf }, this.sessionId!);
    this.trace = await build();
    // The host's trace writer flushes on a short timer, so a turn that just ended (one a job's end started) can still be a flush behind:
    // read again for up to 5 s while the trace complains. A real problem stays and the step that checks it fails as before.
    for (let waited = 0; this.trace.problems.length > 0 && waited < 5000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      this.trace = await build();
    }
    this.rendered = renderSessionTrace(this.trace);
    return this.trace;
  }

  nodes(kind: TraceKind): ITraceNode[] {
    return (this.trace?.nodes ?? []).filter((node) => node.kind === kind);
  }

  /** The standard deployment: clock, storage, scripted providers, our own loop, the router, file tools, a tool plugin of ours, skills, the trace archive. */
  standardRows(): Record<string, unknown>[] {
    return [
      { id: "clock", module: `${REPO_PLUGINS}/plugin-clock/src/Manual.ts`, options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: `${REPO_PLUGINS}/plugin-storage/src/Storage.ts`, options: { url: `libsql:${this.dir}/data/loop.db` } },
      ...[...this.providers].map(([id, replies]) => ({
        id: `provider-${id}`,
        module: `${REPO_PLUGINS}/plugin-providers/src/Fake.ts`,
        options: { id, model: "scripted", cycle: false, replies, ...this.cards.get(id) },
      })),
      { id: "own", module: `${REPO_PLUGINS}/plugin-harnesses/src/AgentHarness.ts` },
      { id: "router", module: `${REPO_PLUGINS}/plugin-harnesses/src/Router.ts` },
      { id: "builtin", module: `${REPO_PLUGINS}/plugin-tools/src/Builtin.ts`, options: { root: `${this.dir}/box`, tools: [BuiltinTool.CurrentTime, BuiltinTool.HttpGet, BuiltinTool.FileRead, BuiltinTool.FileWrite] } },
      { id: "greet", module: `${this.dir}/plugins/Tools.ts` },
      { id: "skills", module: `${REPO_PLUGINS}/plugin-skills/src/Directory.ts`, options: { directory: `${this.dir}/skills` } },
      { id: "archive", module: `${REPO_PLUGINS}/plugin-trace/src/Archive.ts`, options: { dir: this.archiveDir } },
      ...this.extraRows,
    ];
  }

  async bootStandard(): Promise<void> {
    mkdirSync(this.path("box"), { recursive: true });
    mkdirSync(this.path("data"), { recursive: true });
    // JSON is YAML
    writeFileSync(this.path("plugins.yaml"), JSON.stringify({ plugins: this.standardRows() }, null, 2));
    await this.boot("plugins.yaml");
  }

  /** The kernel is stopped and booted again from `file`: another process, over the same database file and archive. */
  async reboot(file: string): Promise<void> {
    await this.host?.dispose();
    this.host = undefined;
    await this.live.dispose();
    this.kernel = undefined;
    this.uow = undefined;
    this.env = undefined;
    await this.boot(file);
  }
}

export const fullLoopSteps = new StepRegistry<FullLoopWorld>();
const steps = fullLoopSteps;
fullLoopSteps.use(endToEndSteps as unknown as StepRegistry<FullLoopWorld>);

// ── the deployment ──

steps.step("the provider {string} replies:", (world: FullLoopWorld, id: string, yaml: string) => {
  world.providers.set(id, Bun.YAML.parse(world.fill(yaml)) as unknown[]);
});

steps.step("the extra plugin {string} from {string} with the options {string}", (world: FullLoopWorld, id: string, module: string, options: string) => {
  world.extraRows.push({ id, module: world.fill(module), options: JSON.parse(world.fill(options)) as unknown });
});

steps.step("a kernel booted from the standard plugins", async (world: FullLoopWorld) => {
  await world.bootStandard();
});

steps.step("the kernel is rebooted with the provider {string} now replying:", async (world: FullLoopWorld, id: string, yaml: string) => {
  world.providers.set(id, Bun.YAML.parse(world.fill(yaml)) as unknown[]);
  await world.host?.dispose();
  world.host = undefined;
  await world.live.dispose();
  world.kernel = undefined;
  world.uow = undefined;
  world.env = undefined;
  await world.bootStandard();
});

steps.step("the file {string} does not exist", (world: FullLoopWorld, file: string) => {
  expect(existsSync(world.path(file))).toBe(false);
});

// ── the agent, built from the registries ──

function describeMessage(message: AiMessage): string[] {
  return message.content.map((part) => {
    if (part.kind === "text") {
      return `${message.role.value}: text "${part.text}"`;
    }
    if (part.kind === "tool_use") {
      return `${message.role.value}: tool_use ${part.name} ${JSON.stringify(part.input)}`;
    }
    if (part.kind === "tool_result") {
      return `${message.role.value}: tool_result ${part.isError ? "error" : "ok"} "${typeof part.output === "string" ? part.output : JSON.stringify(part.output)}"`;
    }
    return `${message.role.value}: ${part.kind}`;
  });
}

function transcriptOf(response: AiAgentResponse): string[] {
  return response.output.flatMap((message) => describeMessage(message));
}

/** A line of a transcript, with `*` standing for anything up to the next fixed text (times, ids). */
function matches(expected: string, actual: string): boolean {
  const pattern = expected.split("*").map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${pattern}$`).test(actual);
}

steps.step("the agent is on the harness {string} with the model {string}", (world: FullLoopWorld, harness: string, model: string) => {
  world.plan.harness = named(harness);
  world.plan.model = model;
});

steps.step("the agent may use only the tools {string}", (world: FullLoopWorld, list: string) => {
  world.plan.tools = names(list);
});

steps.step("the agent has nobody to approve its writes", (world: FullLoopWorld) => {
  world.plan.approves = false;
});

steps.step("the agent's approver answers {string}", (world: FullLoopWorld, answer: string) => {
  world.plan.allows = answer === "yes";
});

steps.step("the turn's failure mentions {string}", (world: FullLoopWorld, text: string) => {
  const said = JSON.stringify(world.response?.error ?? world.response?.reason ?? null);
  expect(said).toContain(text);
});

steps.step("the agent has a sub-agent {string} on the model {string} that may use only the tools {string}", (world: FullLoopWorld, name: string, model: string, list: string) => {
  world.plan.delegates.push({ name, model, tools: names(list) });
});

steps.step("after the result of the tool {string} the plugin {string} is unmounted", (world: FullLoopWorld, tool: string, plugin: string) => {
  world.hooks.push({ tool, done: false, act: () => world.live.unmount(plugin) });
});

steps.step(
  "after the result of the tool {string} the file {string} has {string} replaced by {string} and its plugin {string} is reloaded",
  (world: FullLoopWorld, tool: string, file: string, from: string, to: string, plugin: string) => {
    world.hooks.push({
      tool,
      done: false,
      act: async () => {
        const { readFileSync } = await import("node:fs");
        const current = readFileSync(world.path(file), "utf8");
        expect(current).toContain(from);
        world.write(file, current.replace(from, to));
        const result = await world.live.reload(plugin);
        expect(["applied", "unchanged"]).toContain(result.status);
      },
    });
  },
);

steps.step("I run the agent: {string}", async (world: FullLoopWorld, prompt: string) => {
  await world.runAgent(prompt);
});

steps.step("the agent's turn ended as {string}", (world: FullLoopWorld, status: string) => {
  expect(world.response?.status, JSON.stringify(world.response?.error ?? world.response?.reason ?? null)).toBe(status as never);
});

steps.step("the agent's answer is {string}", (world: FullLoopWorld, text: string) => {
  expect(world.response?.answer === null || world.response?.answer === undefined ? "" : aiMessageText(world.response.answer)).toBe(text);
});

steps.step("the transcript of the turn is:", (world: FullLoopWorld, text: string) => {
  const expected = text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const actual = transcriptOf(world.response!);
  expect(actual.length, `the transcript was:\n${actual.join("\n")}`).toBe(expected.length);
  expected.forEach((line, index) => {
    expect(matches(line, actual[index]!), `line ${index + 1}: expected ${line}\n  got      ${actual[index]}\nin:\n${actual.join("\n")}`).toBe(true);
  });
});

steps.step("the turn spent {int} tokens in and {int} tokens out over {int} model calls", (world: FullLoopWorld, input: number, output: number, calls: number) => {
  const usage = world.response!.usage;
  expect(usage.inputTokens).toBe(input);
  expect(usage.outputTokens).toBe(output);
  expect(world.agentEvents.filter((event) => event.kind === "model.generated")).toHaveLength(calls);
});

steps.step("the file {string} holds {string}", async (world: FullLoopWorld, file: string, text: string) => {
  expect(await Bun.file(world.path(file)).text()).toBe(text);
});

steps.step("the harness events of the turn include {string}", (world: FullLoopWorld, list: string) => {
  const kinds = new Set(world.agentEvents.map((event) => event.kind));
  for (const kind of names(list)) {
    expect(kinds.has(kind as never), `no ${kind} event; there were: ${[...kinds].join(", ")}`).toBe(true);
  }
});

steps.step("the turn's tool results were {string}", (world: FullLoopWorld, list: string) => {
  const results = world.agentEvents.filter((event) => event.kind === "tool.result").map((event) => (event.kind === "tool.result" ? event.call : null));
  const seen = results.map((call) => `${call!.name}:${call!.state}`);
  expect(seen).toEqual(names(list));
});

steps.step("the turn's tool result for {string} says {string}", (world: FullLoopWorld, tool: string, text: string) => {
  const call = world.agentEvents.flatMap((event) => (event.kind === "tool.result" && event.call.name === tool ? [event.call] : []))[0];
  expect(call).toBeDefined();
  expect(JSON.stringify(call!.result ?? call!.error)).toContain(text);
});

// ── sessions on the storage seam ──

steps.step("I open a session on the storage seam", async (world: FullLoopWorld) => {
  await world.openSession();
});

steps.step("I send {string} in the session", async (world: FullLoopWorld, prompt: string) => {
  const out = await world.send(prompt);
  await world.sessionEnv.uow.commit();
  world.outputs.push(out);
});

steps.step("I send {string} in the session without waiting", (world: FullLoopWorld, prompt: string) => {
  world.running = world.send(prompt);
});

steps.step("the session's turn finishes", async (world: FullLoopWorld) => {
  const out = await world.running!;
  await world.sessionEnv.uow.commit();
  world.outputs.push(out);
});

steps.step("turn {int} of the session ended as {string}", (world: FullLoopWorld, number: number, state: string) => {
  expect<string>(world.outputs[number - 1]!.turn.state).toBe(state);
});

steps.step("I continue the same session on the storage seam", async (world: FullLoopWorld) => {
  await world.openEnv();
});

steps.step("the session holds {int} turns on its timeline", async (world: FullLoopWorld, count: number) => {
  const session = await world.sessionEnv.uow.sessions.get(world.sessionId!);
  const turns = await world.sessionEnv.uow.turns.onTimeline(session!.activeTimelineId!);
  await world.sessionEnv.uow.commit();
  expect(turns).toHaveLength(count);
});

steps.step("the stored calls of turn {int} are {string}", async (world: FullLoopWorld, number: number, list: string) => {
  const rows = await world.sessionEnv.uow.toolCalls.ofTurn(world.outputs[number - 1]!.turn.id);
  await world.sessionEnv.uow.commit();
  expect(rows.map((row) => `${row.call.name}:${row.state}`)).toEqual(names(list));
});

steps.step("an approval for {string} waits at the origin session", async (world: FullLoopWorld, tool: string) => {
  const until = Date.now() + 8000;
  for (;;) {
    const found = await listPendingApprovals(world.sessionEnv, { caller: world.caller, sessionId: world.sessionId! });
    await world.sessionEnv.uow.commit();
    if (found.length > 0) {
      expect(found).toHaveLength(1);
      expect(found[0]!.tool).toBe(tool);
      expect(found[0]!.rootSessionId).toBe(world.sessionId!);
      return;
    }
    if (Date.now() > until) {
      throw new Error("no approval waited at the origin session");
    }
    await new Promise((done) => setTimeout(done, 20));
  }
});

steps.step("the origin session approves it", async (world: FullLoopWorld) => {
  const [ask] = await listPendingApprovals(world.sessionEnv, { caller: world.caller, sessionId: world.sessionId! });
  await answerApproval(world.sessionEnv, { caller: world.caller, sessionId: world.sessionId!, askId: ask!.askId, approved: true, reason: "yes" });
});

// ── background jobs ──

async function jobsOf(world: FullLoopWorld): Promise<Awaited<ReturnType<ISessionUnitOfWork["jobs"]["listBySession"]>>> {
  const found = await world.sessionEnv.uow.jobs.listBySession(world.sessionId!);
  await world.sessionEnv.uow.commit();
  return found;
}

steps.step("the background work of the tool plugin is released and its end delivered", async (world: FullLoopWorld) => {
  (globalThis as unknown as Record<string, () => void>)["__reportRelease"]!();
  const until = Date.now() + 8000;
  for (;;) {
    const [job] = await jobsOf(world);
    // the claim commits first, the delivery after: wait for both
    if (job?.deliveredAt != null && job.delivery !== null) {
      return;
    }
    if (Date.now() > until) {
      throw new Error("the job's end was not delivered");
    }
    await new Promise((done) => setTimeout(done, 20));
  }
});

// The host runs the turn a job's delivery made (its `onTurnPending` is `runDetached`), so the step waits for that run to end; it does not claim the turn itself.
steps.step("the turn the job's end started is run and ends as {string}", async (world: FullLoopWorld, state: string) => {
  const [job] = await jobsOf(world);
  expect(job!.deliveredTurnId).not.toBeNull();
  const until = Date.now() + 20_000;
  let turn = await world.sessionEnv.uow.turns.get(job!.deliveredTurnId!);
  while (turn !== null && !sessionTurnStateTerminal(turn.state) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    await world.sessionEnv.uow.commit();
    turn = await world.sessionEnv.uow.turns.get(job!.deliveredTurnId!);
  }
  expect<string | undefined>(turn?.state).toBe(state);
});

steps.step("the trace has a job for {string} that {word} with {string}, delivered as {string}, started by the call that asked for it", (world: FullLoopWorld, tool: string, state: string, output: string, delivery: string) => {
  const jobs = world.nodes(TraceKind.Job);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]!.data).toMatchObject({ tool, state, output, delivery });
  const call = world.trace!.nodes.find((node) => node.id === jobs[0]!.parentId);
  expect(call?.kind).toBe(TraceKind.ToolCall);
  expect(call?.data["tool"]).toBe(tool);
  // the turn that delivered its end hangs from the job
  const delivered = world.trace!.nodes.find((node) => node.kind === TraceKind.Turn && node.turnId === jobs[0]!.data["deliveredTurnId"]);
  expect(delivered?.parentId).toBe(jobs[0]!.id);
});

// ── the trace, explained from stored data ──

steps.step("I explain the session from its stored data", async (world: FullLoopWorld) => {
  await world.explain();
});

steps.step("the trace has no problems", (world: FullLoopWorld) => {
  expect(world.trace!.problems).toEqual([]);
});

steps.step("the trace has exactly one root, the session", (world: FullLoopWorld) => {
  const roots = world.trace!.nodes.filter((node) => node.parentId === null);
  expect(roots.map((node) => node.kind)).toEqual([TraceKind.Session]);
  expect(roots[0]!.sessionId).toBe(world.sessionId!);
});

steps.step("every step of the trace hangs from a step the trace has", (world: FullLoopWorld) => {
  const ids = new Set(world.trace!.nodes.map((node) => node.id));
  for (const node of world.trace!.nodes) {
    expect(node.parentId === null || ids.has(node.parentId), `${node.id} hangs from ${node.parentId}`).toBe(true);
  }
});

steps.step("the trace's tool calls are {string}", (world: FullLoopWorld, list: string) => {
  expect(world.nodes(TraceKind.ToolCall).map((node) => String(node.data["tool"]))).toEqual(names(list));
});

steps.step("every tool call of the trace hangs from the model response that asked for it and has its result", (world: FullLoopWorld) => {
  const byId = new Map(world.trace!.nodes.map((node) => [node.id, node]));
  const calls = world.nodes(TraceKind.ToolCall);
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    const parent = byId.get(call.parentId!);
    expect(parent?.kind, `${call.id} hangs from ${call.parentId}`).toBe(TraceKind.ModelResponse);
    expect(parent!.data["requestedTools"] as string[]).toContain(String(call.data["tool"]));
    // the model response is the message the call names as its source
    expect(parent!.data["messageId"]).toBe(call.data["sourceMessageId"]);
    const result = byId.get(`tool_result:${call.turnId}:${call.data["callId"]}`);
    expect(result?.parentId).toBe(call.id);
  }
});

steps.step("every model response of the trace hangs from its model request", (world: FullLoopWorld) => {
  const byId = new Map(world.trace!.nodes.map((node) => [node.id, node]));
  const responses = world.nodes(TraceKind.ModelResponse);
  expect(responses.length).toBeGreaterThan(0);
  for (const response of responses) {
    expect(byId.get(response.parentId!)?.kind).toBe(TraceKind.ModelRequest);
  }
});

steps.step("the trace's tool results are {string}", (world: FullLoopWorld, list: string) => {
  expect(world.nodes(TraceKind.ToolResult).map((node) => `${String(world.trace!.nodes.find((one) => one.id === node.parentId)!.data["tool"])}:${String(node.data["state"])}`)).toEqual(names(list));
});

steps.step("the trace's turns used {int} tokens in and {int} tokens out in {int} model calls", (world: FullLoopWorld, input: number, output: number, calls: number) => {
  const responses = world.nodes(TraceKind.ModelResponse);
  expect(responses).toHaveLength(calls);
  const sum = (key: "inputTokens" | "outputTokens"): number => responses.reduce((total, node) => total + Number((node.data["usage"] as Record<string, number>)[key]), 0);
  expect(sum("inputTokens")).toBe(input);
  expect(sum("outputTokens")).toBe(output);
  // and what the turn rows say is what the responses add up to
  const turns = world.nodes(TraceKind.Turn);
  expect(turns.reduce((total, node) => total + Number((node.data["usage"] as Record<string, number>)["inputTokens"]), 0)).toBe(input);
});

steps.step("every step of the trace that took time says how long", (world: FullLoopWorld) => {
  for (const node of world.trace!.nodes.filter((one) => one.kind === TraceKind.ModelResponse || one.kind === TraceKind.ToolResult)) {
    expect(typeof node.durationMs, node.id).toBe("number");
  }
});

function servedBy(world: FullLoopWorld, kind: TraceKind, tool: string | null): ITraceNode[] {
  return world.nodes(kind).filter((node) => tool === null || node.data["tool"] === tool);
}

steps.step("the tool calls of {string} were served by the plugin {string}", (world: FullLoopWorld, tool: string, plugin: string) => {
  const calls = servedBy(world, TraceKind.ToolCall, tool);
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call.provenance[0]?.plugin).toBe(plugin);
    expect(call.provenance[0]?.bundle?.length ?? 0).toBeGreaterThan(0);
  }
});

steps.step("the tool calls of {string} were served by {int} different bundles of the plugin {string}", (world: FullLoopWorld, tool: string, count: number, plugin: string) => {
  const calls = servedBy(world, TraceKind.ToolCall, tool);
  expect(calls.every((call) => call.provenance[0]?.plugin === plugin)).toBe(true);
  expect(new Set(calls.map((call) => call.provenance[0]?.bundle)).size).toBe(count);
});

steps.step("the tool call number {int} of {string} was served by a bundle that differs from number {int}", (world: FullLoopWorld, left: number, tool: string, right: number) => {
  const calls = servedBy(world, TraceKind.ToolCall, tool);
  expect(calls[left - 1]?.provenance[0]?.bundle).toBeDefined();
  expect(calls[left - 1]?.provenance[0]?.bundle).not.toBe(calls[right - 1]?.provenance[0]?.bundle);
});

steps.step("the tool call of {string} number {int} says {string}", (world: FullLoopWorld, tool: string, number: number, text: string) => {
  const call = servedBy(world, TraceKind.ToolCall, tool)[number - 1]!;
  const result = world.trace!.nodes.find((node) => node.id === `tool_result:${call.turnId}:${call.data["callId"]}`);
  expect(String(result?.data["output"])).toContain(text);
});

steps.step("the model calls were served by the model {string} of the plugin {string} through the provider {string} of the plugin {string}", (world: FullLoopWorld, model: string, plugin: string, provider: string, providerPlugin: string) => {
  const requests = world.nodes(TraceKind.ModelRequest);
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    const modelRow = request.provenance.find((one) => one.kind === "model");
    const providerRow = request.provenance.find((one) => one.kind === "provider");
    expect(modelRow).toMatchObject({ id: model, plugin });
    expect(providerRow).toMatchObject({ id: provider, plugin: providerPlugin });
    expect(providerRow?.bundle?.length ?? 0).toBeGreaterThan(0);
  }
});

steps.step("every turn of the trace ran on the harness {string} served by the plugin {string}", (world: FullLoopWorld, harness: string, plugin: string) => {
  const turns = world.nodes(TraceKind.Turn);
  expect(turns.length).toBeGreaterThan(0);
  for (const turn of turns) {
    expect(turn.provenance[0]).toMatchObject({ kind: "harness", id: named(harness), plugin });
  }
});

steps.step("the tool call of {string} number {int} was served by the plugin {string}", (world: FullLoopWorld, tool: string, number: number, plugin: string) => {
  expect(servedBy(world, TraceKind.ToolCall, tool)[number - 1]?.provenance[0]?.plugin).toBe(plugin);
});

steps.step("the tool call of {string} was not served by any plugin", (world: FullLoopWorld, tool: string) => {
  const call = servedBy(world, TraceKind.ToolCall, tool)[0]!;
  expect(call.provenance[0]?.plugin).toBeNull();
});

steps.step("the tool call of {string} number {int} was served by no plugin and failed", (world: FullLoopWorld, tool: string, number: number) => {
  const call = servedBy(world, TraceKind.ToolCall, tool)[number - 1]!;
  expect(call.provenance[0]?.plugin).toBeNull();
  const result = world.trace!.nodes.find((node) => node.id === `tool_result:${call.turnId}:${call.data["callId"]}`)!;
  expect(result.data["state"]).toBe("failed");
});

steps.step("the call of the skill {string} was served by the plugin {string}", (world: FullLoopWorld, skill: string, plugin: string) => {
  const call = world.nodes(TraceKind.ToolCall).find((node) => node.data["tool"] === "skills")!;
  expect(call.provenance[0]).toMatchObject({ kind: "skill", id: skill, plugin });
});

steps.step("the trace has {int} sessions and {int} turns", (world: FullLoopWorld, sessions: number, turns: number) => {
  expect(world.trace!.sessions).toHaveLength(sessions);
  expect(world.nodes(TraceKind.Turn)).toHaveLength(turns);
});

steps.step("the trace reaches the session of the sub-agent {string} from the lead's call of it", (world: FullLoopWorld, name: string) => {
  const child = world.nodes(TraceKind.Session).find((node) => node.data["agentRef"] === name)!;
  expect(child).toBeDefined();
  const call = world.trace!.nodes.find((node) => node.id === child.parentId)!;
  expect(call.kind).toBe(TraceKind.ToolCall);
  expect(call.data["tool"]).toBe(name);
  expect(call.sessionId).toBe(world.sessionId!);
  expect(child.data["parentSessionId"]).toBe(world.sessionId!);
  // the child's own turn, model calls and tool calls are under it
  const below = new Set<string>([child.id]);
  for (const node of world.trace!.nodes) {
    if (node.parentId !== null && below.has(node.parentId)) {
      below.add(node.id);
    }
  }
  expect([...below].some((id) => id.startsWith("turn:"))).toBe(true);
  expect(world.trace!.nodes.filter((node) => below.has(node.id) && node.kind === TraceKind.ToolCall).length).toBeGreaterThan(0);
});

steps.step("the sub-agent {string} calls were served by the plugin {string} for {string}", (world: FullLoopWorld, name: string, plugin: string, tool: string) => {
  const child = world.nodes(TraceKind.Session).find((node) => node.data["agentRef"] === name)!;
  const calls = world.nodes(TraceKind.ToolCall).filter((node) => node.sessionId === child.sessionId && node.data["tool"] === tool);
  expect(calls.length).toBeGreaterThan(0);
  expect(calls[0]!.provenance[0]?.plugin).toBe(plugin);
});

steps.step("the trace shows an approval for {string} raised in the session of {string} and answered by {string}", (world: FullLoopWorld, tool: string, name: string, person: string) => {
  const child = world.nodes(TraceKind.Session).find((node) => node.data["agentRef"] === name)!;
  const asks = world.nodes(TraceKind.EscalatedApproval);
  expect(asks).toHaveLength(1);
  expect(asks[0]!.data).toMatchObject({ tool, state: "answered", answeredBy: person, raisedSessionId: child.sessionId, rootSessionId: world.sessionId! });
  expect((asks[0]!.data["path"] as string[])[0]).toBe(world.sessionId!);
  expect(world.trace!.nodes.find((node) => node.id === asks[0]!.parentId)?.sessionId).toBe(child.sessionId);
});

steps.step("the trace shows an approval for {string} decided as {string}", (world: FullLoopWorld, tool: string, decision: string) => {
  const found = world.nodes(TraceKind.Approval).filter((node) => node.data["tool"] === tool);
  expect(found.length).toBeGreaterThan(0);
  expect(found[0]!.data["decision"]).toBe(decision);
  expect(world.trace!.nodes.find((node) => node.id === found[0]!.parentId)?.kind).toBe(TraceKind.ToolCall);
});

steps.step("the trace's turns were noted by {int} different boots of the kernel", (world: FullLoopWorld, count: number) => {
  expect(new Set(world.nodes(TraceKind.Turn).map((node) => node.provenance[0]?.boot)).size).toBe(count);
});

steps.step("the trace's turn {int} model request {int} was sent {int} messages", (world: FullLoopWorld, turn: number, request: number, count: number) => {
  const turnNode = world.nodes(TraceKind.Turn)[turn - 1]!;
  const requests = world.nodes(TraceKind.ModelRequest).filter((node) => node.turnId === turnNode.turnId);
  expect(requests[request - 1]?.data["messages"]).toBe(count);
});

steps.step("the trace of turn {int} was served by a bundle of {string} that differs from turn {int}", (world: FullLoopWorld, left: number, tool: string, right: number) => {
  const turns = world.nodes(TraceKind.Turn);
  const bundleOf = (turn: ITraceNode): string | undefined =>
    servedBy(world, TraceKind.ToolCall, tool).find((node) => node.turnId === turn.turnId)?.provenance[0]?.bundle;
  expect(bundleOf(turns[left - 1]!)).toBeDefined();
  expect(bundleOf(turns[left - 1]!)).not.toBe(bundleOf(turns[right - 1]!));
});

steps.step("the stored events of the session are deleted", async (world: FullLoopWorld) => {
  const { rmSync } = await import("node:fs");
  rmSync(world.path("archive/traces"), { recursive: true, force: true });
});

steps.step("the trace has a problem mentioning {string}", (world: FullLoopWorld, text: string) => {
  expect(world.trace!.problems.join(" | ")).toContain(text);
});

steps.step("the rendered trace contains {string}", (world: FullLoopWorld, text: string) => {
  expect(world.rendered).toContain(named(text));
});

steps.step("the rendered trace is printed", (world: FullLoopWorld) => {
  process.stderr.write(`\n${world.rendered}\n`);
});

steps.step("the provenance archive holds a record for every tool call of the trace", (world: FullLoopWorld) => {
  for (const call of world.nodes(TraceKind.ToolCall)) {
    expect(call.provenance.length, call.id).toBeGreaterThan(0);
  }
});
