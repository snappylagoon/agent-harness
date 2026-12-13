import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";
import { z } from "zod";

import { FILES } from "../support/FileTools";
import { AiAgent } from "@agent-harness/agent/Agent";
import type { AiDelegate, AiDelegateFinish } from "@agent-harness/agent/Delegates";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiHarnessRegistry } from "@agent-harness/agent/harness/index";
import type { IAiHarness } from "@agent-harness/agent/harness/index";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import type { AiJobRecord } from "@agent-harness/agent/tools/Jobs";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { enabledProviderModels, loadModelFiles } from "@agent-harness/core/models/File";
import { providerModelAddress } from "@agent-harness/core/models/Catalogue";
import { registerHarnesses } from "@agent-harness/harnesses";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import type { AiToolDeclaration } from "@agent-harness/agent/tools/Local";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import type { Scripted } from "../agent/EngineSupport";
import type { EscalationSetup } from "./EscalationSteps";
import type { SessionStore } from "./SessionStore";

/** What a feature says for a harness: `own` is our own loop, whatever it is currently called. */
export function harnessNamed(key: string): string {
  return key === "own" ? HARNESS_NAME : key;
}

/** What a feature says for a provider: a model address. `scripted` is the deterministic model of the fake features. */
const KEYED = enabledProviderModels(loadModelFiles()).filter((model) => model.key !== undefined);

export const PROVIDERS: Readonly<Record<string, string>> = {
  bedrock: "bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0",
  ollama: "ollama:qwen3.5:9b",
  scripted: "test:m",
  // every keyed offering of `config/model_providers.yaml`, by its key: sonnet55, grok47, glm5, ...
  ...Object.fromEntries(KEYED.map((model) => [model.key as string, providerModelAddress(model)])),
};

export type Approval = "approve" | "refuse" | "nobody";

/** What a feature can give a sub-agent to work with: the working folder's files, the note-saving tool, or the weather. */
export type SubAgentKind = "files" | "notes" | "weather";

export type SubAgentSetup = {
  readonly name: string;
  readonly description: string;
  readonly kind: SubAgentKind;
  maxSteps?: number;
  readonly script: Scripted[];
};

export type CallSeen = { name: string; state: string };

/** One scenario's state: what it set up, and everything that happened. */
export class World {
  readonly work: string = mkdtempSync(join(tmpdir(), "bdd-"));

  harnessKey = "own";

  providerKey = "scripted";

  approval: Approval = "approve";

  /** The CLI's own read-only tools instead of ours served over MCP. */
  ownReadTools = false;

  budget: { maxSteps?: number; maxSeconds?: number } = {};

  readonly localTools = new Set<string>();

  fileTools = false;

  readonly script: Scripted[] = [];

  /** What the `save_note` tool wrote: the proof that a write did, or did not, happen. */
  readonly saved: string[] = [];

  readonly events: AiAgentEvent[] = [];

  readonly calls = new Map<string, CallSeen>();

  /** Every approval the person was asked, as the tool and input they were shown. */
  readonly asked: { tool: string; input: unknown }[] = [];

  responses: AiAgentResponse[] = [];

  /** The sub-agents the lead can call, and what each one's run ended as. */
  readonly subAgents: SubAgentSetup[] = [];

  readonly subGenerators = new Map<string, ScriptedGenerator>();

  readonly finished: AiDelegateFinish[] = [];

  /** Building a lead that is too deep (the depth feature). */
  buildError: Error | null = null;

  error: Error | null = null;

  generator: ScriptedGenerator | null = null;

  agent: AiAgent | null = null;

  /** A harness lookup (the registry feature). */
  registry: AiHarnessRegistry | null = null;

  built: { harness: IAiHarness | null; error: Error | null } | null = null;

  /** The last session process's output (the sessions feature). */
  sessionId = "";

  sessionDb = join(this.work, "session.sqlite");

  sessionOutput: string[] = [];

  // ── sub-agent sessions (SessionSteps.ts) ───────────────────────────────────

  /** An in-memory session store with the lead's session, for the sub-agent sessions feature. */
  sessionStore: SessionStore | null = null;

  // ── approvals that move up the chain of sessions (EscalationSteps.ts) ───────

  /** The lead, its chain of sub-agents and the run in flight, for the approval escalation feature. */
  escalation: EscalationSetup | null = null;

  get model(): string {
    const model = PROVIDERS[this.providerKey];
    if (model === undefined) {
      throw new Error(`no provider called '${this.providerKey}': ${Object.keys(PROVIDERS).join(", ")}`);
    }
    return model;
  }

  get harnessName(): string {
    return harnessNamed(this.harnessKey);
  }

  get last(): AiAgentResponse {
    const response = this.responses.at(-1);
    if (response === undefined) {
      throw new Error(`no turn ran${this.error === null ? "" : `: ${this.error.message}`}`);
    }
    return response;
  }

  get answerText(): string {
    return aiAgentResponseOutputText(this.last);
  }

  writeFile(name: string, content: string): void {
    const path = join(this.work, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }

  /** The tools a scenario names, as declarations. Their effects are visible: `save_note` records what it wrote. */
  private declared(): AiToolDeclaration[] {
    return [...this.localTools].map((name) => this.declaration(name));
  }

  private declaration(name: string): AiToolDeclaration {
    const all: Record<string, AiToolDeclaration> = {
      get_weather: tool({
        name: "get_weather",
        description: "Current temperature in celsius for a city.",
        input: z.object({ city: z.string() }),
        access: AiToolAccess.Read,
        run: ({ city }) => ({ city, celsius: city.toLowerCase() === "lisbon" ? 21 : 12 }),
      }),
      get_stock: tool({
        name: "get_stock",
        description: "Stock price for a ticker symbol.",
        input: z.object({ ticker: z.string() }),
        access: AiToolAccess.Read,
        run: ({ ticker }) => {
          if (ticker.toUpperCase() !== "ACME") {
            throw new Error(`unknown ticker ${ticker}`);
          }
          return { ticker: "ACME", price: 42.5 };
        },
      }),
      save_note: tool({
        name: "save_note",
        description: "Save a note. A person must approve it.",
        input: z.object({ text: z.string() }),
        access: AiToolAccess.Write,
        run: ({ text }) => {
          this.saved.push(text);
          return { saved: true };
        },
      }),
    };
    const found = all[name] ?? this.jobTool(name);
    if (found === undefined) {
      throw new Error(`no tool called '${name}': ${Object.keys(all).join(", ")}`);
    }
    return found;
  }

  /** The tool name as the model sees it: ours are in a group, so `save_note` is `local___save_note`; a sub-agent's is its own. */
  modelToolName(name: string): string {
    if (this.subAgents.some((sub) => sub.name === name)) {
      return name;
    }
    return this.localTools.has(name) ? `local___${name}` : `files___${name}`;
  }

  /** One sub-agent: an agent of its own on the world's model, with the tools its kind has. */
  private subAgent(sub: SubAgentSetup): AiDelegate {
    const tools =
      sub.kind === "files" ? builtinTools(this.work, { tools: FILES }) : [this.declaration(sub.kind === "notes" ? "save_note" : "get_weather")];
    const generator = this.providerKey === "scripted" ? new ScriptedGenerator(...(sub.script.length > 0 ? sub.script : [answer("ok")])) : null;
    if (generator !== null) {
      this.subGenerators.set(sub.name, generator);
    }
    return {
      name: sub.name,
      description: sub.description,
      agent: new AiAgent(sub.name, {
        model: this.model,
        ...(generator === null ? {} : { client: generator }),
        instructions: "You are a sub-agent. Do exactly the task you are given, using your tools, and reply with the result in one short sentence.",
        tools: tools as never,
        settings: { generation: { text: { maxOutputTokens: 600 } } } as never,
      }),
      ...(sub.maxSteps === undefined ? {} : { maxSteps: sub.maxSteps }),
      maxSeconds: 90,
      onFinish: (finish) => void this.finished.push(finish),
    };
  }

  harness(): IAiHarness | null {
    const registry = registerHarnesses(AiHarnessRegistry.default());
    return registry.build(this.harnessName, {
      cwd: this.work,
      model: this.model,
      ...(this.ownReadTools ? { options: { tools: this.harnessKey === "pi" ? ["read", "grep", "find", "ls"] : ["Read", "Grep", "Glob", "LS"] } } : {}),
    });
  }

  buildAgent(): AiAgent {
    const groups: Record<string, unknown> = {};
    if (this.localTools.size > 0) {
      groups["local"] = this.declared();
    }
    if (this.fileTools) {
      groups["files"] = builtinTools(this.work, { tools: FILES });
    }
    if (this.providerKey === "scripted") {
      this.generator = new ScriptedGenerator(...(this.script.length > 0 ? this.script : [answer("ok")]));
    }
    const agent = new AiAgent("worker", {
      model: this.model,
      ...(this.generator === null ? {} : { client: this.generator }),
      harness: this.harness(),
      instructions: "You are a precise assistant. Use the tools you are given. Keep answers to one short sentence.",
      ...(Object.keys(groups).length > 0 ? { tools: groups as never } : {}),
      ...(this.subAgents.length > 0 ? { delegates: this.subAgents.map((sub) => this.subAgent(sub)) } : {}),
      approver:
        this.approval === "nobody"
          ? null
          : async (ask): Promise<boolean> => {
              const context = (ask as { context?: { tool?: string; input?: unknown } }).context ?? {};
              this.asked.push({ tool: String(context.tool ?? ""), input: context.input });
              return this.approval === "approve";
            },
      settings: { budget: { maxSeconds: 150, ...this.budget }, generation: { text: { maxOutputTokens: 600 } } } as never,
    });
    this.trackJobs(agent);
    return agent;
  }

  /** Ask the agent. A turn that throws is kept as `error`, so a step can say it was expected. */
  async ask(prompt: string, options: { continuing?: boolean; cancelAfterMs?: number } = {}): Promise<void> {
    this.agent ??= this.buildAgent();
    try {
      const run = this.agent
        .request(prompt, {
          caller: { id: "tester@example.com", name: "Tester", kind: "user" } as never,
          ...(options.continuing && this.responses.length > 0 ? { previous: this.last } : {}),
        })
        .onEvent((event) => {
          this.events.push(event);
          const call = (event as unknown as { call?: { toolUseId?: string; callId?: string; name?: string; state?: string } }).call;
          if (call?.name !== undefined && (event.kind === "tool.started" || event.kind === "tool.result" || event.kind === "tool.approval_denied")) {
            this.calls.set(`${call.callId ?? call.toolUseId}`, { name: call.name, state: String(call.state) });
          }
        });
      if (options.cancelAfterMs !== undefined) {
        setTimeout(() => void run.cancel("stopped by the person"), options.cancelAfterMs);
      }
      const response = await run;
      this.responses.push(response);
    } catch (error) {
      this.error = error instanceof Error ? error : new Error(String(error));
    }
  }

  /** Try to build a lead with `levels` agents stacked under it, each the sole delegate of the one above. */
  buildChain(levels: number): void {
    try {
      let current = new AiAgent("level-0", { model: this.model, client: new ScriptedGenerator(answer("ok")) });
      for (let level = 1; level <= levels; level += 1) {
        current = new AiAgent(`level-${level}`, {
          model: this.model,
          client: new ScriptedGenerator(answer("ok")),
          delegates: [{ name: `sub_${level}`, description: "the next level down", agent: current }],
        });
      }
    } catch (error) {
      this.buildError = error as Error;
    }
  }

  /** Script the deterministic model: `call <tool> <json>` or `answer <text>`. */
  scriptRow(kind: string, first: string, second: string): void {
    this.scriptInto(this.script, kind, first, second, (name) => this.modelToolName(name));
  }

  /** The same, into any script: a sub-agent's, whose tools are given directly and so carry no group in their names. */
  scriptInto(target: Scripted[], kind: string, first: string, second: string, nameOf: (tool: string) => string): void {
    if (kind === "call") {
      target.push(toolCall(nameOf(first), { id: `tu-${target.length + 1}`, input: second === "" ? {} : JSON.parse(second) }));
    } else if (kind === "answer") {
      target.push(answer(first));
    } else {
      throw new Error(`a scripted row is 'call' or 'answer', not '${kind}'`);
    }
  }

  // ── background jobs (JobSteps.ts) ──────────────────────────────────────────

  /** What the background tools wait on: the job's work ends when this is resolved. */
  readonly jobWork = Promise.withResolvers<string>();

  /** How many times a background tool's work began, and whether its signal was aborted. */
  jobRuns = 0;

  jobAborted = false;

  /** What `deploy` (a background write) deployed. */
  readonly deployed: string[] = [];

  /** Every job the agent's host reported settled, in order. */
  readonly settledJobs: AiJobRecord[] = [];

  /** Set when the job is to end while the turn runs (the foreground `slow_lookup` ends it). */
  endJobDuringTurn: string | null = null;

  private jobTool(name: string): AiToolDeclaration | undefined {
    if (name === "run_tests") {
      return tool({
        name,
        description: "Run the test suite. It takes a while, so it runs in the background.",
        input: z.object({ suite: z.string().default("all") }),
        access: AiToolAccess.Read,
        background: true,
        run: async (_input, { signal }) => {
          this.jobRuns += 1;
          signal.addEventListener("abort", () => {
            this.jobAborted = true;
          });
          return await this.jobWork.promise;
        },
      });
    }
    if (name === "deploy") {
      return tool({
        name,
        description: "Deploy to a target. A person must approve it. It runs in the background.",
        input: z.object({ target: z.string() }),
        access: AiToolAccess.Write,
        background: true,
        run: async ({ target }) => {
          this.deployed.push(target);
          return `deployed ${target}`;
        },
      });
    }
    if (name === "slow_lookup") {
      return tool({
        name,
        description: "A lookup that takes a moment.",
        input: z.object({}),
        access: AiToolAccess.Read,
        run: async () => {
          if (this.endJobDuringTurn !== null) {
            this.jobWork.resolve(this.endJobDuringTurn);
          }
          await new Promise((resolve) => setTimeout(resolve, 150));
          return "found";
        },
      });
    }
    return undefined;
  }

  private trackJobs(agent: AiAgent): void {
    agent.jobs.onSettled((job) => void this.settledJobs.push(job));
  }

  /** What a step vocabulary that owns processes or connections cleans up after the scenario (LiveEscalationSteps.ts). */
  readonly cleanups: (() => void)[] = [];

  /** Cleanups that must be awaited: a database server or a connection pool to stop. Run by `disposeAsync`, before `dispose`. */
  readonly asyncCleanups: (() => Promise<void>)[] = [];

  async disposeAsync(): Promise<void> {
    for (const cleanup of this.asyncCleanups.splice(0).reverse()) {
      try {
        await cleanup();
      } catch {
        // a cleanup that fails must not hide the scenario's own result
      }
    }
  }

  dispose(): void {
    for (const cleanup of this.cleanups) {
      try {
        cleanup();
      } catch {
        // a cleanup that fails must not hide the scenario's own result
      }
    }
    try {
      rmSync(this.work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      // libSQL's engine keeps a database file open until its statements are collected, whatever `close` says (Windows refuses to
      // remove it): a temporary folder left behind must not fail a scenario that passed
      if ((error as { code?: string }).code !== "EBUSY") {
        throw error;
      }
    }
  }
}
