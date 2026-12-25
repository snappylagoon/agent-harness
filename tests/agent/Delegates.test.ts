import { describe, expect, test } from "bun:test";
import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import type { AiAgentOptions } from "@agent-harness/agent/Agent";
import type { AiDelegateFinish } from "@agent-harness/agent/Delegates";
import { MAX_DELEGATION_DEPTH } from "@agent-harness/agent/Delegates";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { aiMessageText } from "@agent-harness/core/Messages";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import { ScriptedGenerator, SlowModel, answer, chatSaid, toolCall } from "./EngineSupport";

const ann = AiCallerSchema.parse({ id: "ann" });

function agent(id: string, generator: ScriptedGenerator, extra: Partial<AiAgentOptions> = {}): AiAgent {
  return new AiAgent(id, { model: "test:m", client: generator, ...extra });
}

type Seen = { readonly name: string; readonly state: string };

async function ask(lead: AiAgent, prompt = "go"): Promise<{ response: Awaited<ReturnType<AiAgent["request"]>>; calls: Seen[] }> {
  const calls: Seen[] = [];
  const response = await lead.request(prompt, { caller: ann }).onEvent((event: AiAgentEvent) => {
    const call = (event as unknown as { call?: { name: string; state: string } }).call;
    if (event.kind === "tool.result" && call !== undefined) {
      calls.push({ name: call.name, state: call.state });
    }
  });
  return { response, calls };
}

const note = (saved: string[]) =>
  tool({
    name: "save_note",
    description: "Save a note.",
    input: z.object({ text: z.string() }),
    access: AiToolAccess.Write,
    run: ({ text }) => {
      saved.push(text);
      return { saved: true };
    },
  });

const weather = tool({
  name: "get_weather",
  description: "Weather.",
  input: z.object({ city: z.string() }),
  access: AiToolAccess.Read,
  run: ({ city }) => ({ city, celsius: 21 }),
});

describe("a delegate is a tool the lead calls", () => {
  test("the task goes in, the delegate's answer comes back as the result, and it knows nothing else", async () => {
    const child = new ScriptedGenerator(answer("platform-team"));
    const researcher = agent("researcher", child);
    const lead = agent("lead", new ScriptedGenerator(toolCall("researcher", { input: { task: "who owns atlas?" } }), answer("It is platform-team.")), {
      delegates: [{ name: "researcher", description: "Finds who owns what.", agent: researcher }],
    });
    const { response, calls } = await ask(lead, "Who owns atlas? Ask the researcher.");
    expect(response.status).toBe("completed");
    expect(aiAgentResponseOutputText(response)).toBe("It is platform-team.");
    expect(calls).toEqual([{ name: "researcher", state: "succeeded" }]);
    expect(child.requests).toHaveLength(1);
    expect(chatSaid(child.requests[0]!)).toEqual([{ role: "user", text: "who owns atlas?" }]);
  });

  test("the lead's model is offered the delegate with a task parameter and the description it was given", async () => {
    const generator = new ScriptedGenerator(answer("ok"));
    const lead = agent("lead", generator, {
      delegates: [{ name: "researcher", description: "Finds who owns what.", agent: agent("researcher", new ScriptedGenerator(answer("x"))) }],
    });
    await ask(lead);
    const offered = (generator.requests[0]!.tools as { function: { name: string; description?: string; parameters?: unknown } }[]).find((one) => one.function.name === "researcher")?.function;
    expect(offered?.description).toBe("Finds who owns what.");
    expect(offered?.parameters).toMatchObject({ required: ["task"], properties: { task: { type: "string" } } });
  });

  test("a delegate that requires an issue takes its number beside the task, and a call without a valid one never starts it", async () => {
    const generator = new ScriptedGenerator(answer("ok"));
    await ask(agent("lead", generator, { delegates: [{ name: "builder", description: "d", issue: "required", agent: agent("builder", new ScriptedGenerator(answer("x"))) }] }));
    const offered = (generator.requests[0]!.tools as { function: { name: string; parameters?: unknown } }[]).find((one) => one.function.name === "builder")?.function;
    expect(offered?.parameters).toMatchObject({ required: ["task", "issue"], properties: { issue: { type: "integer" } } });
    for (const input of [{ task: "t" }, { task: "t", issue: 0 }, { task: "t", issue: "3" }, { task: "t", issue: 1.5 }]) {
      const child = new ScriptedGenerator(answer("never"));
      const lead = agent("lead", new ScriptedGenerator(toolCall("builder", { input }), answer("no")), { delegates: [{ name: "builder", description: "d", issue: "required", agent: agent("builder", child) }] });
      expect((await ask(lead)).calls).toEqual([{ name: "builder", state: "failed" }]);
      expect(child.calls).toBe(0);
    }
  });

  test("a delegate with an optional issue takes it beside the task, needs none, and a given invalid one never starts it", async () => {
    const generator = new ScriptedGenerator(answer("ok"));
    await ask(agent("lead", generator, { delegates: [{ name: "builder", description: "d", issue: "optional", agent: agent("builder", new ScriptedGenerator(answer("x"))) }] }));
    const offered = (generator.requests[0]!.tools as { function: { name: string; parameters?: unknown } }[]).find((one) => one.function.name === "builder")?.function;
    expect(offered?.parameters).toMatchObject({ required: ["task"], properties: { issue: { type: "integer" } } });
    for (const [input, started] of [[{ task: "t" }, 1], [{ task: "t", issue: 4 }, 1], [{ task: "t", issue: 0 }, 0], [{ task: "t", issue: "3" }, 0], [{ task: "t", issue: 1.5 }, 0]] as const) {
      const child = new ScriptedGenerator(answer("done"));
      const lead = agent("lead", new ScriptedGenerator(toolCall("builder", { input }), answer("no")), { delegates: [{ name: "builder", description: "d", issue: "optional", agent: agent("builder", child) }] });
      expect((await ask(lead)).calls).toEqual([{ name: "builder", state: started === 1 ? "succeeded" : "failed" }]);
      expect(child.calls).toBe(started);
    }
  });

  test("grouped delegates are offered as agent_list and agent_start, not as tools of their own", async () => {
    const generator = new ScriptedGenerator(answer("ok"));
    const researcher = agent("researcher", new ScriptedGenerator(answer("x")));
    await ask(agent("lead", generator, { delegates: [{ name: "agent_researcher", agentId: "researcher", grouped: true, description: "Finds.", agent: researcher }] }));
    const names = (generator.requests[0]!.tools as { function: { name: string } }[]).map((one) => one.function.name).sort();
    expect(names).toEqual(["agent_list", "agent_start"]);
  });

  test("one agent_start call starts every entry with its own task, and names the one it cannot start", async () => {
    const children = [new ScriptedGenerator(answer("first")), new ScriptedGenerator(answer("second"))];
    const delegates = ["one", "two"].map((id, index) => ({ name: `agent_${id}`, agentId: id, grouped: true, description: "d", agent: agent(id, children[index]!) }));
    const agents = [{ agent: "one", task: "a" }, { agent: "two", task: "b" }, { agent: "missing", task: "c" }];
    const lead = agent("lead", new ScriptedGenerator(toolCall("agent_start", { input: { agents } }), answer("done")), { delegates });
    expect((await ask(lead)).calls).toEqual([{ name: "agent_start", state: "succeeded" }]);
    expect(children.map((child) => chatSaid(child.requests[0]!))).toEqual([[{ role: "user", text: "a" }], [{ role: "user", text: "b" }]]);
  });

  test("a call without a task never starts the delegate", async () => {
    const child = new ScriptedGenerator(answer("never"));
    const lead = agent("lead", new ScriptedGenerator(toolCall("researcher", { input: {} }), answer("could not")), {
      delegates: [{ name: "researcher", description: "d", agent: agent("researcher", child) }],
    });
    const { calls } = await ask(lead);
    expect(calls).toEqual([{ name: "researcher", state: "failed" }]);
    expect(child.calls).toBe(0);
  });

  test.each([
    ["is offered with a description", undefined, true],
    ["is not offered by a delegate that cannot check one", "no_check", false],
  ])("the optional model argument %s", async (_name, variant, offered) => {
    const lead = new ScriptedGenerator(answer("ok"));
    const delegate = { name: "researcher", description: "Finds.", agent: agent("researcher", new ScriptedGenerator(answer("x"))), ...(variant === undefined ? { validateModel: async () => null } : {}) };
    await agent("lead", lead, { delegates: [delegate] }).request("go", { caller: ann });
    const schema = (lead.requests[0]!.tools as { function: { name: string; parameters?: { properties: Record<string, { description?: string }> } } }[]).find((one) => one.function.name === "researcher")!.function.parameters!;
    expect(Object.hasOwn(schema.properties, "model")).toBe(offered);
    if (offered) {
      expect(schema.properties["model"]!.description).toContain("<provider>:<offering>");
    }
  });

  test("a model the catalogue refuses is a tool error the lead reads, and the delegate never starts", async () => {
    const child = new ScriptedGenerator(answer("never"));
    const delegate = { name: "researcher", description: "Finds.", agent: agent("researcher", child), validateModel: async (address: string) => (address === "test:ok" ? null : `no provider '${address}'`) };
    const lead = agent("lead", new ScriptedGenerator(toolCall("researcher", { input: { task: "t", model: "nope:x" } }), answer("ok")), { delegates: [delegate] });
    const { calls } = await ask(lead);
    expect(calls).toEqual([{ name: "researcher", state: "failed" }]);
    expect(child.calls).toBe(0);
  });

  test("onEvent sees the delegate's own events, and onFinish its response with the tokens it spent", async () => {
    const events: string[] = [];
    const finished: AiDelegateFinish[] = [];
    const lead = agent("lead", new ScriptedGenerator(toolCall("researcher", { input: { task: "t" } }), answer("done")), {
      delegates: [
        {
          name: "researcher",
          description: "d",
          agent: agent("researcher", new ScriptedGenerator(answer("found"))),
          onEvent: (event, call) => void events.push(`${call.delegate}:${event.kind}`),
          onFinish: (finish) => void finished.push(finish),
        },
      ],
    });
    await ask(lead);
    expect(events).toContain("researcher:turn.started");
    expect(events.at(-1)).toBe("researcher:turn.ended");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ delegate: "researcher", response: { status: "completed" } });
    expect(finished[0]!.response.usage.inputTokens + finished[0]!.response.usage.outputTokens).toBeGreaterThan(0);
  });
});

describe("a delegate's writes ask the lead's person", () => {
  const delegating = (saved: string[], approver: AiAgentOptions["approver"]): AiAgent =>
    agent("lead", new ScriptedGenerator(toolCall("worker", { input: { task: "save it" } }), answer("finished")), {
      approver,
      delegates: [
        {
          name: "worker",
          description: "Saves notes.",
          agent: agent("worker", new ScriptedGenerator(toolCall("save_note", { input: { text: "ship it" } }), answer("saved")), {
            tools: [note(saved)],
          }),
        },
      ],
    });

  test("approved: the person is asked once, shown the delegate's tool, and the write happens", async () => {
    const saved: string[] = [];
    const asked: string[] = [];
    const lead = delegating(saved, async (ask) => {
      asked.push(String((ask as { context?: { tool?: string } }).context?.tool));
      return true;
    });
    const { response, calls } = await ask(lead);
    expect(response.status).toBe("completed");
    expect(asked).toEqual(["save_note"]);
    expect(saved).toEqual(["ship it"]);
    expect(calls).toEqual([{ name: "worker", state: "succeeded" }]);
  });

  test("refused: nothing is written, and the lead's call fails as denied, telling it so", async () => {
    const saved: string[] = [];
    const lead = delegating(saved, async () => false);
    const { calls } = await ask(lead);
    expect(saved).toEqual([]);
    expect(calls).toEqual([{ name: "worker", state: "failed" }]);
  });

  test("nobody to ask: the delegate is not offered a tool that writes, so nothing is written", async () => {
    const saved: string[] = [];
    const lead = delegating(saved, null);
    await ask(lead);
    expect(saved).toEqual([]);
  });

  test("the delegate's own approver is not used: the lead's person answers, never the delegate approving itself", async () => {
    const saved: string[] = [];
    let selfApproved = 0;
    const worker = agent("worker", new ScriptedGenerator(toolCall("save_note", { input: { text: "x" } }), answer("saved")), {
      tools: [note(saved)],
      approver: async () => {
        selfApproved += 1;
        return true;
      },
    });
    const lead = agent("lead", new ScriptedGenerator(toolCall("worker", { input: { task: "save" } }), answer("done")), {
      approver: async () => false,
      delegates: [{ name: "worker", description: "d", agent: worker }],
    });
    await ask(lead);
    expect(selfApproved).toBe(0);
    expect(saved).toEqual([]);
  });
});

describe("a delegate has a budget of its own", () => {
  test("one step is not enough for a tool and an answer: the delegate is exhausted, and the lead goes on", async () => {
    const worker = agent("worker", new ScriptedGenerator(toolCall("get_weather", { input: { city: "Oslo" } }), answer("21")), {
      tools: [weather],
    });
    const lead = agent("lead", new ScriptedGenerator(toolCall("worker", { input: { task: "weather" } }), answer("it could not finish")), {
      delegates: [{ name: "worker", description: "d", agent: worker, maxSteps: 1 }],
    });
    const { response, calls } = await ask(lead);
    expect(calls).toEqual([{ name: "worker", state: "failed" }]);
    expect(response.status).toBe("completed");
    expect(aiAgentResponseOutputText(response)).toBe("it could not finish");
  });

  test("a delegate whose model call fails fails the lead's call, not the lead's turn", async () => {
    const broken = new ScriptedGenerator(aiCallError({ kind: AiCallErrorKind.Transport, code: "down", message: "down", retryable: false }));
    const lead = agent("lead", new ScriptedGenerator(toolCall("worker", { input: { task: "t" } }), answer("it failed")), {
      delegates: [{ name: "worker", description: "d", agent: agent("worker", broken) }],
    });
    const { response, calls } = await ask(lead);
    expect(calls).toEqual([{ name: "worker", state: "failed" }]);
    expect(response.status).toBe("completed");
  });
});

describe("the stack of agents is checked when it is built", () => {
  const chain = (depth: number): AiAgent => {
    let current = agent("a0", new ScriptedGenerator(answer("x")));
    for (let level = 1; level <= depth; level += 1) {
      current = agent(`a${level}`, new ScriptedGenerator(answer("x")), {
        delegates: [{ name: `d${level}`, description: "d", agent: current }],
      });
    }
    return current;
  };

  test("an agent with no delegates is 0 deep, and each lead above is one deeper", () => {
    expect(chain(0).delegationDepth).toBe(0);
    expect(chain(2).delegationDepth).toBe(2);
  });

  test(`${MAX_DELEGATION_DEPTH} deep is allowed and one more is refused`, () => {
    expect(chain(MAX_DELEGATION_DEPTH).delegationDepth).toBe(MAX_DELEGATION_DEPTH);
    expect(() => chain(MAX_DELEGATION_DEPTH + 1)).toThrow(/at most/);
  });

  test("a name the model cannot call, a name twice, and no description are refused", () => {
    const child = agent("c", new ScriptedGenerator(answer("x")));
    const build = (delegates: AiAgentOptions["delegates"]): AiAgent => agent("l", new ScriptedGenerator(answer("x")), { delegates });
    expect(() => build([{ name: "has space", description: "d", agent: child }])).toThrow(/letters, digits/);
    expect(() =>
      build([
        { name: "a", description: "d", agent: child },
        { name: "a", description: "d", agent: child },
      ]),
    ).toThrow(/two delegates called 'a'/);
    expect(() => build([{ name: "a", description: " ", agent: child }])).toThrow(/needs a description/);
  });
});

async function until(check: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
  const stop = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > stop) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("stopping the lead stops its delegates", () => {
  const stopped = async (): Promise<{ leadStatus: string; finished: AiDelegateFinish[]; saved: string[]; asked: number }> => {
    const saved: string[] = [];
    const finished: AiDelegateFinish[] = [];
    let asked = 0;
    const workerModel = new SlowModel(400, toolCall("save_note", { input: { text: "after the stop" } }), answer("done"));
    const worker = agent("worker", workerModel, { tools: [note(saved)] });
    const lead = agent("lead", new ScriptedGenerator(toolCall("worker", { input: { task: "save" } }), answer("ok")), {
      approver: async () => {
        asked += 1;
        return true;
      },
      delegates: [{ name: "worker", description: "d", agent: worker, onFinish: (finish) => void finished.push(finish) }],
    });
    const run = lead.request("go", { caller: ann });
    void workerModel.started.then(() => run.cancel("the person pressed stop"));
    const response = await run;
    await workerModel.waited;
    await until(() => finished.length > 0, "the delegate to finish");
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { leadStatus: response.status, finished, saved, asked };
  };

  test("a stop while the delegate is working ends it, so it writes nothing and the person is not asked", async () => {
    const result = await stopped();
    expect(result.leadStatus).toBe("canceled");
    expect(result.finished.map((finish) => finish.response.status)).toEqual(["canceled"]);
    expect(result.saved).toEqual([]);
    expect(result.asked).toBe(0);
  });

  test("a stop while the delegate waits for the person's answer ends it, and nothing is written", async () => {
    const saved: string[] = [];
    const finished: AiDelegateFinish[] = [];
    const worker = agent("worker", new ScriptedGenerator(toolCall("save_note", { input: { text: "never" } }), answer("done")), {
      tools: [note(saved)],
    });
    let asking: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => (asking = resolve));
    const lead = agent("lead", new ScriptedGenerator(toolCall("worker", { input: { task: "save" } }), answer("ok")), {
      approver: () => {
        asking();
        return new Promise<boolean>(() => undefined);
      },
      delegates: [{ name: "worker", description: "d", agent: worker, onFinish: (finish) => void finished.push(finish) }],
    });
    const run = lead.request("go", { caller: ann });
    void asked.then(() => run.cancel("the person pressed stop"));
    const response = await run;
    await until(() => finished.length > 0, "the delegate to finish");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(response.status).toBe("canceled");
    expect(finished.map((finish) => finish.response.status)).toEqual(["canceled"]);
    expect(saved).toEqual([]);
  });
});

describe("a delegate's task_folder argument", () => {
  const offeredSchema = (generator: ScriptedGenerator) =>
    (generator.requests[0]!.tools as { function: { name: string; parameters?: { properties: Record<string, unknown> } } }[]).find((one) => one.function.name === "builder")!.function.parameters!;

  test.each([
    ["with the flag", "optional" as const, true],
    ["without the flag", undefined, false],
  ])("the tool %s has task_folder: %p", async (_name, flag, has) => {
    const generator = new ScriptedGenerator(answer("ok"));
    const delegate = { name: "builder", description: "d", ...(flag === undefined ? {} : { taskFolder: flag }), agent: agent("builder", new ScriptedGenerator(answer("x"))) };
    await ask(agent("lead", generator, { delegates: [delegate] }));
    expect(Object.hasOwn(offeredSchema(generator).properties, "task_folder")).toBe(has);
  });

  test.each([
    ["an empty name", "optional" as const, { task: "t", task_folder: " " }],
    ["a name that is not text", "optional" as const, { task: "t", task_folder: 3 }],
    ["a name for a delegate without the flag", undefined, { task: "t", task_folder: "x" }],
  ])("%s never starts the delegate", async (_name, flag, input) => {
    const child = new ScriptedGenerator(answer("never"));
    const delegate = { name: "builder", description: "d", ...(flag === undefined ? {} : { taskFolder: flag }), agent: agent("builder", child) };
    const lead = agent("lead", new ScriptedGenerator(toolCall("builder", { input }), answer("no")), { delegates: [delegate] });
    expect((await ask(lead)).calls).toEqual([{ name: "builder", state: "failed" }]);
    expect(child.calls).toBe(0);
  });
});

describe("a delegate's optional timeout_seconds argument", () => {
  test("is offered on both direct delegates and agent_start entries, rejects non-positive inputs, and steers + disables tools instead of hard-stopping", async () => {
    let toolRuns = 0;
    const slowLookup = tool({
      name: "slow_lookup",
      description: "Slow lookup.",
      input: z.object({}),
      access: AiToolAccess.Read,
      run: async () => {
        toolRuns += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return "found";
      },
    });
    const childGen = new ScriptedGenerator(
      toolCall("slow_lookup", { id: "tu-1" }),
      toolCall("slow_lookup", { id: "tu-2" }),
      answer("wrapped up summary"),
    );
    const worker = agent("worker", childGen, { tools: [slowLookup] });
    const leadGen = new ScriptedGenerator(
      toolCall("worker", { input: { task: "search", timeout_seconds: 0.01 } }),
      answer("lead done"),
    );
    const lead = agent("lead", leadGen, {
      delegates: [{ name: "worker", description: "Searches.", agent: worker }],
    });
    const { response, calls } = await ask(lead);
    expect(response.status).toBe("completed");
    expect(calls).toEqual([{ name: "worker", state: "succeeded" }]);
    // First tool ran before the 10ms soft limit expired; second attempted tool call was blocked by RunTools!
    expect(toolRuns).toBe(1);
    const secondChildReq = JSON.stringify(childGen.requests[1]);
    expect(secondChildReq).toContain("reached your time limit");
    expect(secondChildReq).toContain("Tool calls are now disabled");
    const thirdChildReq = JSON.stringify(childGen.requests[2]);
    expect(thirdChildReq).toContain("the time for this turn is up: tools are off, write your final answer now");
    expect(JSON.stringify(leadGen.requests[1])).toContain("(stopped at its time limit; this is its summary)");

    for (const bad of [0, -5, "10"]) {
      const never = new ScriptedGenerator(answer("never"));
      const badLead = agent("lead", new ScriptedGenerator(toolCall("worker", { input: { task: "t", timeout_seconds: bad } }), answer("no")), {
        delegates: [{ name: "worker", description: "d", agent: agent("worker", never) }],
      });
      expect((await ask(badLead)).calls).toEqual([{ name: "worker", state: "failed" }]);
      expect(never.calls).toBe(0);
    }

    const groupedGen = new ScriptedGenerator(answer("ok"));
    await ask(agent("lead", groupedGen, {
      delegates: [{ name: "agent_worker", agentId: "worker", grouped: true, description: "Searches.", agent: agent("worker", new ScriptedGenerator(answer("x"))) }],
    }));
    const startTool = (groupedGen.requests[0]!.tools as { function: { name: string; parameters?: { properties: { agents: { items: { properties: Record<string, unknown> } } } } } }[]).find((one) => one.function.name === "agent_start")!;
    expect(Object.hasOwn(startTool.function.parameters!.properties.agents.items.properties, "timeout_seconds")).toBe(true);
  });
});
