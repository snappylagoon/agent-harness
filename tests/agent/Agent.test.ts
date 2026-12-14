import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { AiAgent } from "@agent-harness/agent/Agent";
import { AiCommitError } from "@agent-harness/agent/events/Emitter";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { aiHarnessCapabilities } from "@agent-harness/agent/harness/Port";
import type { IAiHarness } from "@agent-harness/agent/harness/Port";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { AiAnswerSchema } from "@agent-harness/core/ask/index";
import { CATALOG_TOOLS } from "@agent-harness/core/CatalogNames";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { AiApprovalAsk } from "@agent-harness/core/ask/index";
import { ManualClock } from "@agent-harness/core/Clock";
import { countingIds } from "@agent-harness/core/Ids";
import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import type { IAiMemoryStore } from "@agent-harness/core/Memory";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { ScriptedGenerator, answer, chatSaid, chatSystemText, chatTexts, chatToolNames, chatToolResults, toolCall } from "./EngineSupport";
import { AT, assistant, user } from "./support";
import { USER, runtimeWithRuns } from "./harnessSupport";

function agentWith(
  generator: ScriptedGenerator,
  extra: Partial<ConstructorParameters<typeof AiAgent>[1]> = {},
): AiAgent {
  return new AiAgent("triage", {
    model: "test:m",
    client: generator,
    clock: new ManualClock(AT),
    ids: countingIds("id"),
    ...extra,
  });
}

const kinds = (events: readonly AiAgentEvent[]): string[] => events.map((event) => event.kind);

describe("AiAgent: one request", () => {
  test("is a value to await: the turn's events in order, and a response with the answer", async () => {
    const events: AiAgentEvent[] = [];
    const generator = new ScriptedGenerator(answer("It is found."));
    const agent = agentWith(generator);
    const response = await agent.request("Why did checkout fail?").onEvent((event) => void events.push(event));
    expect(response).toMatchObject({ status: "completed", model: "test:m", agent: { id: "triage", name: "triage" } });
    expect(aiAgentResponseOutputText(response)).toBe("It is found.");
    expect(kinds(events)[0]).toBe("request.received");
    expect(kinds(events)).toContain("turn.started");
    expect(kinds(events).at(-1)).toBe("turn.ended");
    expect(events.map((event) => event.seq)).toEqual(events.map((_event, index) => index + 1));
    expect(response.seq).toBe(events.length);
    expect(response.traceId).toBeNull();
  });

  test("is a stream to iterate: every event, then the response, last", async () => {
    const items: unknown[] = [];
    for await (const item of agentWith(new ScriptedGenerator(answer("hi"))).request("hello")) {
      items.push(item);
    }
    const last = items.at(-1) as AiAgentResponse;
    expect(last.status).toBe("completed");
    expect(items.slice(0, -1).every((item) => typeof item === "object" && item !== null && "kind" in item)).toBe(true);
  });

  test("the identity is an id whose name defaults to it, or an identity of its own", () => {
    const generator = new ScriptedGenerator(answer("x"));
    expect(new AiAgent("a", { model: "p:m", client: generator }).identity).toEqual({ id: "a", name: "a" });
    expect(new AiAgent({ id: "a", name: "Triage" }, { model: "p:m", client: generator }).identity.name).toBe("Triage");
  });

  test("configured delegates expose frozen descriptors retaining their original owners", () => {
    const child = agentWith(new ScriptedGenerator(answer("unused")));
    const descriptor = { name: "reviewer", description: "Synthetic configured reviewer", agent: child, maxSteps: 3 };
    const parent = agentWith(new ScriptedGenerator(answer("unused")), { delegates: [descriptor] });
    const configured = parent.configuredDelegates;
    expect(Object.isFrozen(configured)).toBe(true);
    expect(Object.isFrozen(configured[0])).toBe(true);
    expect(configured[0]).not.toBe(descriptor);
    expect(configured[0]).toEqual(descriptor);
    expect(configured[0]!.agent).toBe(child);
    expect(() => Object.assign(configured[0]!, { name: "foreign_delegate" })).toThrow();
    expect(parent.configuredDelegates[0]!.name).toBe("reviewer");
  });
  test("the instructions are the system message, and a conversation continues from the response before it", async () => {
    const generator = new ScriptedGenerator(answer("first"), answer("second"));
    const agent = agentWith(generator, { instructions: "be brief" });
    const first = await agent.request("one");
    const second = await agent.request("two", { previous: first });
    expect(second.previousId).toBe(first.id);
    expect(aiAgentResponseOutputText(second)).toBe("second");
    const sent = generator.requests[1];
    expect(sent && chatSystemText(sent)).toBe("be brief");
    expect(sent && chatSaid(sent).map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    // a response is the history it ended with
    const third = await agent.request("three", { context: second });
    expect(third.previousId).toBe(second.id);
  });

  test("a request that cannot start is a returned failed response and one request.refused, never thrown", async () => {
    const events: AiAgentEvent[] = [];
    const agent = agentWith(new ScriptedGenerator(answer("never")), { settings: { tools: { enabled: ["echo"] } } });
    const response = await agent.request("hi", { tools: ["nope"] }).onEvent((event) => void events.push(event));
    expect(response).toMatchObject({ status: "failed", context: null, error: { code: "tool_not_enabled" } });
    expect(response.cause).toMatchObject({ code: "invalid_request", source: "request.tools" });
    expect(kinds(events)).toEqual(["request.refused"]);
    expect(events[0]).toMatchObject({ stage: "tools", modelId: "test:m", requestedTools: ["nope"] });
  });

  test("a badly typed argument is refused as invalid_request, at the arguments stage", async () => {
    const events: AiAgentEvent[] = [];
    const agent = agentWith(new ScriptedGenerator(answer("never")));
    const response = await agent.request({ not: "a message" } as never).onEvent((event) => void events.push(event));
    expect(response).toMatchObject({ status: "failed", error: { code: "invalid_request" } });
    expect(events[0]).toMatchObject({ kind: "request.refused", stage: "arguments" });
  });

  test("a model the client refuses is returned as it is, at the settings stage", async () => {
    const events: AiAgentEvent[] = [];
    const generator = new ScriptedGenerator(answer("never"));
    (generator as { textSettings: unknown }).textSettings = async (address: string) =>
      aiCallError({ kind: AiCallErrorKind.Request, code: "unknown_model", message: `no ${address}`, retryable: false });
    const response = await agentWith(generator).request("hi").onEvent((event) => void events.push(event));
    expect(response).toMatchObject({ status: "failed", error: { code: "unknown_model" } });
    expect(events[0]).toMatchObject({ kind: "request.refused", stage: "settings" });
  });
});

describe("AiAgent: the model is a setting, and the more specific wins", () => {
  test("the agent's model is the base, its settings override it, a request's settings override those, and model= wins", async () => {
    const generator = new ScriptedGenerator(answer("x"));
    const base = agentWith(generator);
    expect(base.settings.generation?.text?.model).toBe("test:m");

    const overridden = new AiAgent("a", {
      model: "test:m",
      client: generator,
      settings: { generation: { text: { model: "test:settings", temperature: 0.2 } } },
    });
    expect(overridden.defaults.model).toBe("test:settings");
    expect(overridden.defaults.settings).toEqual({ temperature: 0.2 });

    expect((await overridden.request("hi")).model).toBe("test:settings");
    expect((await overridden.request("hi", { settings: { generation: { text: { model: "test:request" } } } })).model).toBe(
      "test:request",
    );
    expect((await overridden.request("hi", { model: "test:explicit", settings: { generation: { text: { model: "test:request" } } } })).model).toBe(
      "test:explicit",
    );
  });

  test("the flat forms still work: a knob is generation.text, grant is tools.enabled", () => {
    const agent = new AiAgent("a", {
      model: "test:m",
      client: new ScriptedGenerator(answer("x")),
      settings: { temperature: 0.3, grant: ["echo"] },
    });
    expect(agent.settings.generation?.text?.temperature).toBe(0.3);
    expect(agent.defaults.enabled).toEqual(["echo"]);
  });

  test("a request may set a knob without touching what the agent set", async () => {
    const generator = new ScriptedGenerator(answer("x"));
    const agent = new AiAgent("a", {
      model: "test:m",
      client: generator,
      settings: { temperature: 0.2 },
    });
    await agent.request("hi", { knobs: { maxOutputTokens: 50 } });
    expect(generator.requests[0]).toMatchObject({ temperature: 0.2, max_completion_tokens: 50 });
  });
});

describe("AiAgent: tools and approvals", () => {
  test("a read tool runs, and a write tool the person approves runs with the answer recorded", async () => {
    const { runtime, ran } = runtimeWithRuns();
    const asked: AiApprovalAsk[] = [];
    const generator = new ScriptedGenerator(
      toolCall("note", { input: { text: "hi" } }),
      answer("Saved."),
    );
    const agent = agentWith(generator, {
      tools: runtime,
      approver: async (ask) => {
        if (ask.kind === "approval") {
          asked.push(ask);
        }
        return true;
      },
    });
    const response = await agent.request("note it", { caller: USER });
    expect(response.status).toBe("completed");
    expect(ran).toEqual(["note:hi"]);
    expect(asked[0]?.context).toMatchObject({ tool: "note", input: { text: "hi" } });
  });

  test("a person who declines ends the turn canceled with their words, and nothing ran", async () => {
    const { runtime, ran } = runtimeWithRuns();
    const generator = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("never"));
    const agent = agentWith(generator, { tools: runtime, approver: async () => false });
    const response = await agent.request("note it", { caller: USER });
    expect(response).toMatchObject({ status: "canceled", cause: { code: "approval_declined" } });
    expect(response.reason).toContain("approval declined by ana");
    expect(ran).toEqual([]);
  });

  test("without an approver the tools that need approval are not offered at all", async () => {
    const { runtime } = runtimeWithRuns();
    const generator = new ScriptedGenerator(answer("ok"));
    await agentWith(generator, { tools: runtime }).request("hi");
    expect(chatToolNames(generator.requests[0]!)).toEqual(["echo"]);
  });

  test("the enabled list narrows the runtime's tools, and a request narrows it again", async () => {
    const { runtime } = runtimeWithRuns();
    const generator = new ScriptedGenerator(answer("ok"), answer("ok"));
    const agent = agentWith(generator, { tools: runtime, approver: async () => true, settings: { tools: { enabled: ["echo", "note"] } } });
    await agent.request("hi", { tools: ["echo"] });
    expect(chatToolNames(generator.requests[0]!)).toEqual(["echo"]);
    const refused = await agent.request("hi", { tools: ["other"] });
    expect(refused.error?.code).toBe("tool_not_enabled");
  });

  test("a runtime that holds a session is opened for the run and closed after it", async () => {
    const opened: string[] = [];
    const { runtime } = runtimeWithRuns();
    const session = Object.assign(Object.create(runtime) as typeof runtime, {
      async open() {
        opened.push("open");
        return this;
      },
      async aclose() {
        opened.push("close");
      },
    });
    await agentWith(new ScriptedGenerator(answer("ok")), { tools: session }).request("hi");
    expect(opened).toEqual(["open", "close"]);
  });

  test("a runtime whose server is down is a failed response with its own words, not a throw", async () => {
    const { AiToolsUnavailable } = await import("@agent-harness/agent/tools/Contract");
    const down = {
      async tools(): Promise<never> {
        throw new AiToolsUnavailable("the server is down");
      },
      async invoke(): Promise<never> {
        throw new Error("never");
      },
    };
    const response = await agentWith(new ScriptedGenerator(answer("ok")), { tools: down, settings: { tools: { enabled: ["x"] } } }).request("hi");
    expect(response).toMatchObject({ status: "failed", error: { code: "tools_unavailable", retryable: true } });
  });

  test("a skill that loads on demand is listed in the system message and its tool is offered whatever the grant says", async () => {
    const skill = AiSkillSchema.parse({
      name: "billing",
      description: "How billing works",
      template: "Billing instructions.",
      directory: "skills/billing",
      loading: "on_demand",
    });
    const generator = new ScriptedGenerator(toolCall("skills", { input: { skill_name: "billing" } }), answer("done"));
    const agent = agentWith(generator, { skills: [skill], settings: { tools: { enabled: [] } } });
    const response = await agent.request("hi");
    expect(response.status).toBe("completed");
    expect(chatToolNames(generator.requests[0]!)).toEqual([CATALOG_TOOLS.ListSkills, CATALOG_TOOLS.SkillResource, "skills"]);
    expect(chatSystemText(generator.requests[0]!)).toContain("<name>billing</name>");
    expect(chatToolResults(generator.requests[1]!)[0]).toBe("Billing instructions.");
  });
});

describe("AiAgent: listening", () => {
  test("a subscription covers every run from the next on, and offEvent stops it however it was subscribed", async () => {
    const seen: string[] = [];
    const agent = agentWith(new ScriptedGenerator(answer("ok"), answer("ok"), answer("ok")));
    const handler = (event: AiAgentEvent): void => void seen.push(event.kind);
    agent.onCompleted(handler);
    await agent.request("one");
    expect(seen).toEqual(["turn.ended"]);
    expect(agent.offEvent(handler)).toBe(true);
    expect(agent.offEvent(handler)).toBe(false);
    await agent.request("two");
    expect(seen).toEqual(["turn.ended"]);
  });

  test("a handler that throws is skipped and never fails the run", async () => {
    const agent = agentWith(new ScriptedGenerator(answer("ok")));
    agent.onEvent(() => {
      throw new Error("handler bug");
    });
    const log = console.error;
    // the emitter logs a handler that throws: that line is not this test's output
    console.error = (): void => undefined;
    try {
      expect((await agent.request("hi")).status).toBe("completed");
    } finally {
      console.error = log;
    }
  });

  test("a commit sink that refuses an event stops the run: thrown, with the turn announced failed to the observers", async () => {
    const seen: AiAgentEvent[] = [];
    const agent = agentWith(new ScriptedGenerator(answer("ok")), {
      commit: async (event) => {
        if (event.kind === "model.generated") {
          throw new Error("the store is down");
        }
      },
    });
    agent.onEvent((event) => void seen.push(event));
    await expect((async () => await agent.request("hi"))()).rejects.toBeInstanceOf(AiCommitError);
    const last = seen.at(-1);
    expect(last).toMatchObject({ kind: "turn.ended", state: "failed", error: null });
    expect((last as { reason: string }).reason).toStartWith("aborted: AiCommitError");
  });
});

describe("AiAgent: cancel", () => {
  test("a cancel asked during the run ends it canceled at the next gate, with its reason", async () => {
    const generator = new ScriptedGenerator(toolCall("echo", { input: { text: "x" } }), answer("never"));
    const { runtime } = runtimeWithRuns();
    const agent = agentWith(generator, { tools: runtime });
    const run = agent.request("hi");
    run.on("model.generated", () => void run.cancel("user pressed stop"));
    const response = await run;
    expect(response).toMatchObject({ status: "canceled", reason: "user pressed stop", cause: { code: "canceled_by_user" } });
  });
});

describe("AiAgent: a harness of its own", () => {
  const noGraph: IAiHarness = {
    name: "cli",
    capabilities: aiHarnessCapabilities(),
    run: async () => {
      throw new Error("not run here");
    },
  };

  test("a harness with no graph refuses one, and refuses routing by an assistant", () => {
    const client = new ScriptedGenerator(answer("x"));
    const { DEFAULT_GRAPH } = require("@agent-harness/agent/default/index") as typeof import("@agent-harness/agent/default/index");
    expect(() => new AiAgent("a", { model: "p:m", client, harness: noGraph, graph: DEFAULT_GRAPH })).toThrow(/harness_has_no_graph/);
    expect(
      () => new AiAgent("a", { model: "p:m", client, harness: noGraph, settings: { routing: { mode: "assistant" } } }),
    ).toThrow(/harness_has_no_graph/);
  });

  test("a harness that cannot suspend refuses an agent that suspends", () => {
    const client = new ScriptedGenerator(answer("x"));
    expect(() => new AiAgent("a", { model: "p:m", client, harness: noGraph, settings: { wait: { suspend: true } } })).toThrow(
      /harness_cannot_suspend/,
    );
  });

  test("the harness runs the turn, and the agent does the rest: the response is built from what it returns", async () => {
    const seen: string[] = [];
    const harness: IAiHarness = {
      name: "cli",
      capabilities: aiHarnessCapabilities(),
      run: async (context, _step, options) => {
        seen.push(options.closer.name);
        return {
          context,
          status: "completed",
          edge: "cli.completed",
          error: null,
          exhaustedBy: null,
          reason: null,
          cause: null,
          suspension: null,
        };
      },
    };
    const agent = agentWith(new ScriptedGenerator(answer("never")), { harness });
    const response = await agent.request("hi");
    expect(response.status).toBe("completed");
    expect(agent.harness).toBe(harness);
    expect(seen).toEqual(["close"]);
  });
});

describe("AiAgent: contextFrom", () => {
  test("a history that happened elsewhere is a context to continue, its turn the last exchange", async () => {
    const generator = new ScriptedGenerator(answer("next"));
    const agent = agentWith(generator);
    const context = await agent.contextFrom([user("u0", "one"), assistant("a0", "two"), user("u1", "three")]);
    if ("code" in context) {
      throw new Error(context.message);
    }
    expect(context.messages).toHaveLength(3);
    expect(context.turn.messages.map((m) => m.id)).toEqual(["u1"]);
    expect(context.budget).toEqual(agent.defaults.budget);
    const response = await agent.request("four", { context });
    expect(response.status).toBe("completed");
    expect(chatTexts(generator.requests[0]!)).toEqual(["one", "two", "three", "four"]);
  });

  test("a message with no id is given one, and a history with no user message is the invalid_context error", async () => {
    const agent = agentWith(new ScriptedGenerator(answer("x")));
    const context = await agent.contextFrom([aiMessageFromText(AiRole.USER, "hi")]);
    expect("messages" in context && context.messages[0]?.id).toBeTruthy();
    expect(await agent.contextFrom([assistant("a0")])).toMatchObject({ code: "invalid_context", retryable: false });
  });

  test("a title the conversation already has goes on the record, before the last user message", async () => {
    const agent = agentWith(new ScriptedGenerator(answer("x")));
    const context = await agent.contextFrom([user("u0"), assistant("a0"), user("u1")], { title: "Checkout", conversationId: "c1" });
    if ("code" in context) {
      throw new Error(context.message);
    }
    expect(context.conversationId).toBe("c1");
    const roles = context.messages.map((m) => m.role.value);
    expect(roles).toEqual(["user", "assistant", "step", "user"]);
    expect(context.messages[2]?.content[0]).toMatchObject({ type: "titled", text: "Checkout", node: "given" });
  });
});

describe("AiAgent: memory", () => {
  test("what the store recalls is appended to the new turn's message, and what the turn found is saved after", async () => {
    const saved: string[] = [];
    const store: IAiMemoryStore = {
      recall: async (_key, query) => [`about ${query}`],
      save: async (_key, text) => void saved.push(text),
    };
    const generator = new ScriptedGenerator(answer("the answer"));
    const agent = agentWith(generator, { memory: { store, key: "k" } });
    await agent.request("billing?");
    const sent = generator.requests[0];
    expect(sent && chatTexts(sent)[0]).toContain("## Relevant past context\nabout billing?");
    expect(saved).toEqual(["Query: billing?\nFindings: the answer"]);
  });
});

describe("AiAgent: a turn that waits for a person", () => {
  test("a write nobody here can approve suspends the turn, and resume takes it up from the transcript and the suspension alone", async () => {
    const { runtime, ran } = runtimeWithRuns();
    const generator = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Saved."));
    const agent = agentWith(generator, { tools: runtime, settings: { wait: { suspend: true } } });
    const suspended = await agent.request("note it", { caller: USER });
    expect(suspended).toMatchObject({ status: "suspended", cause: null });
    expect(suspended.suspension?.waiting.map((w) => w.ask.id)).toEqual(["approve:tu-1"]);
    expect(ran).toEqual([]);
    const transcript = suspended.context?.messages ?? [];
    const suspension = suspended.suspension;
    if (suspension === null) {
      throw new Error("no suspension");
    }

    const resumed = await agent.resume(
      transcript,
      suspension,
      [AiAnswerSchema.parse({ askId: "approve:tu-1", by: "ana", at: AT, approved: true })],
      { caller: USER },
    );
    expect(resumed).toMatchObject({ status: "completed", id: suspended.id });
    expect(aiAgentResponseOutputText(resumed)).toBe("Saved.");
    expect(ran).toEqual(["note:hi"]);
    expect(resumed.seq).toBeGreaterThan(suspended.seq);
  });

  test("a cancel accepted while the approval is being parked takes effect: the turn ends canceled, not suspended", async () => {
    const { runtime, ran } = runtimeWithRuns();
    const agent = agentWith(new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("x")), {
      tools: runtime,
      settings: { wait: { suspend: true } },
    });
    const run = agent.request("note it", { caller: USER });
    const kinds: string[] = [];
    run.on("tool.approval_requested", () => void run.cancel("stop it"));
    run.onEvent((event) => void kinds.push(event.kind));
    const response = await run;
    expect(response).toMatchObject({ status: "canceled", reason: "stop it", suspension: null });
    expect(kinds.filter((kind) => kind.startsWith("control."))).toEqual(["control.accepted", "control.applied"]);
    expect(ran).toEqual([]);
  });

  test("a resume that answers nothing the turn waits on is refused at the resolutions stage, never thrown", async () => {
    const { runtime } = runtimeWithRuns();
    const events: AiAgentEvent[] = [];
    const agent = agentWith(new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("x")), {
      tools: runtime,
      settings: { wait: { suspend: true } },
    });
    const suspended = await agent.request("note it", { caller: USER });
    const suspension = suspended.suspension;
    if (suspension === null) {
      throw new Error("no suspension");
    }
    const response = await agent
      .resume(suspended.context?.messages ?? [], suspension, [AiAnswerSchema.parse({ askId: "approve:other", by: "ana", at: AT, approved: true })])
      .onEvent((event) => void events.push(event));
    expect(response).toMatchObject({ status: "failed", error: { code: "resolution_not_outstanding" } });
    expect(events[0]).toMatchObject({ kind: "request.refused", stage: "resolutions" });
  });

  test("a resume that gives the turn up ends it canceled, its calls answered", async () => {
    const { runtime } = runtimeWithRuns();
    const agent = agentWith(new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("x")), {
      tools: runtime,
      settings: { wait: { suspend: true } },
    });
    const suspended = await agent.request("note it", { caller: USER });
    const suspension = suspended.suspension;
    if (suspension === null) {
      throw new Error("no suspension");
    }
    const response = await agent.resume(suspended.context?.messages ?? [], suspension, [{ kind: "cancel", reason: "never mind" }]);
    expect(response).toMatchObject({ status: "canceled", reason: "never mind" });
    expect(response.context?.messages.some((m) => m.role === AiRole.TOOL)).toBe(true);
  });

  test("an agent that does not suspend does not take up a suspended turn", async () => {
    const { runtime } = runtimeWithRuns();
    const suspending = agentWith(new ScriptedGenerator(toolCall("note", { input: { text: "hi" } })), {
      tools: runtime,
      settings: { wait: { suspend: true } },
    });
    const suspended = await suspending.request("note it", { caller: USER });
    const suspension = suspended.suspension;
    if (suspension === null) {
      throw new Error("no suspension");
    }
    const other = agentWith(new ScriptedGenerator(answer("x")), { tools: runtime });
    const response = await other.resume(suspended.context?.messages ?? [], suspension, []);
    expect(response).toMatchObject({ status: "failed", error: { code: "resume_not_enabled" } });
  });
});

describe("AiAgent: the operations, called by hand", () => {
  test("title names a context on the operation's model, announces it as operation.completed, and carries the context's caller", async () => {
    const events: AiAgentEvent[] = [];
    const generator = new ScriptedGenerator(answer("hello"), answer(JSON.stringify({ title: "Checkout failure" })));
    const agent = agentWith(generator, {
      settings: { operations: { model: "test:small", title: { executors: [{ endpoint: "chat", request: { temperature: 0 } }] } } },
    });
    agent.onEvent((event) => void events.push(event));
    const response = await agent.request("Why did checkout fail?", { caller: USER });
    events.length = 0;
    const context = response.context;
    if (context === null) {
      throw new Error("no context");
    }
    const found = await agent.title(context);
    expect(found).toMatchObject({ text: "Checkout failure", address: "test:small", caller: USER });
    expect(generator.requests.at(-1)).toMatchObject({ model: "test:small", temperature: 0 });
    expect(events.map((event) => event.kind)).toEqual(["operation.completed"]);
    expect(events[0]).toMatchObject({ node: "agent", run: { operation: OPERATIONS["title.generate"].id, status: "ok", result: { address: "test:small" } } });
  });

  test("title with the turn's allowance for side calls spent makes no call and reports operation.skipped", async () => {
    const events: AiAgentEvent[] = [];
    const generator = new ScriptedGenerator(answer("hello"), answer(JSON.stringify({ title: "Never asked" })));
    const agent = agentWith(generator, { settings: { budget: { maxOperationTokens: 10 } } });
    const response = await agent.request("Why did checkout fail?", { caller: USER });
    const context = response.context;
    if (context === null) {
      throw new Error("no context");
    }
    const spent = { ...context, turn: { ...context.turn, spend: { ...context.turn.spend, operations: { ...context.turn.spend.operations, inputTokens: 50 } } } };
    agent.onEvent((event) => void events.push(event));
    const found = await agent.title(spent);
    expect(found).toMatchObject({ kind: AiCallErrorKind.Request, code: "budget_spent" });
    expect(generator.calls).toBe(1);
    expect(events.map((event) => event.kind)).toEqual(["operation.skipped"]);
  });

  test("classify gives the one of the labels that fits, and a label outside them is the model's error to correct", async () => {
    const generator = new ScriptedGenerator(answer(JSON.stringify({ label: "billing", reason: "money" })));
    const found = await agentWith(generator).classify("my invoice is wrong", { labels: ["billing", "outage"] });
    expect(found).toMatchObject({ label: "billing", reason: "money", address: "test:m" });
  });

  test("decide answers yes or no to a question, given a context", async () => {
    const generator = new ScriptedGenerator(answer(JSON.stringify({ answer: "yes", reason: "it is" })));
    const found = await agentWith(generator).decide("Is this about billing?", { context: "an invoice question" });
    expect(found).toMatchObject({ yes: true, reason: "it is" });
  });

  test("an operation that fails is the error, returned and never thrown, and announces operation.failed", async () => {
    const events: AiAgentEvent[] = [];
    const agent = agentWith(new ScriptedGenerator(answer("hi")));
    agent.onEvent((event) => void events.push(event));
    const found = await agent.classify("text", { labels: [] });
    expect(found).toMatchObject({ code: "invalid_request" });
    expect(events.map((event) => event.kind)).toEqual(["operation.failed"]);
  });
});
