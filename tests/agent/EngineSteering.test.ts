import { describe, expect, test } from "bun:test";

import { AiJobs } from "@agent-harness/agent/tools/JobsMemory";
import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { AiTurnJobs } from "@agent-harness/agent/Jobs";
import { AiCallerKind, AiCallerSchema } from "@agent-harness/core/Caller";
import { AiRole, aiMessageFromText, aiMessageText, aiMessageWithCaller } from "@agent-harness/core/Messages";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { GENERATE } from "@agent-harness/agent/default/nodes/Generate";
import { isFinalAnswer } from "@agent-harness/agent/default/Rules";
import { AiGraph } from "@agent-harness/agent/engine/Graph";
import { AiNode, AiNodeOutput } from "@agent-harness/agent/engine/Node";
import { END } from "@agent-harness/agent/engine/Route";
import { AiSteering, aiSteer } from "@agent-harness/agent/engine/Steering";
import { ThinkingSplitter, withoutThinking } from "@agent-harness/agent/engine/Thinking";
import { to } from "@agent-harness/agent/engine/Transition";
import { AiAgentCommandName } from "@agent-harness/agent/events/Kinds";
import { AiStopReason, AiTurnSchema } from "@agent-harness/core/generation/index";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import type { AiToolInvocation } from "@agent-harness/agent/tools/Contract";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { ScriptedGenerator, agentContext, answer, chatTexts, eventsOf, recordingStep, toolCall } from "./EngineSupport";
import type { Scripted } from "./EngineSupport";
import type { AiGraphStep } from "@agent-harness/agent/engine/Step";

function loop(): AiGraph {
  return new AiGraph("custom.loop", {
    entry: GENERATE,
    closer: CLOSE,
    nodes: [GENERATE.transitions(to(END.completed, { when: isFinalAnswer(), label: "final" }), to(GENERATE, { label: "more" }))],
  });
}

function steer(command: AiAgentCommandName, text: string, options: { reason?: string; by?: string; ref?: string } = {}) {
  return aiSteer(command, aiMessageFromText(AiRole.USER, text), options);
}

describe("the thinking tags", () => {
  test("text inside the tags streams as reasoning, the rest as text, whatever the split", () => {
    const splitter = new ThinkingSplitter();
    const out = [...splitter.feed("Hello <thin"), ...splitter.feed("king>hmm</think"), ...splitter.feed("ing> done"), ...splitter.flush()];

    const joined = (kind: string): string =>
      out
        .filter(([k]) => k === kind)
        .map(([, text]) => text)
        .join("");
    expect(joined("text")).toBe("Hello  done");
    expect(joined("reasoning")).toBe("hmm");
  });

  test("holds back what could still be the start of a tag, and flush gives it up", () => {
    const splitter = new ThinkingSplitter();

    expect(splitter.feed("a <")).toEqual([]);
    expect(splitter.flush()).toEqual([["text", "a <"]]);
  });

  test("without thinking removes every block, an unclosed one to the end", () => {
    expect(withoutThinking("<thinking>x</thinking> Answer <thinking>y</thinking>")).toBe("Answer");
    expect(withoutThinking("Answer <thinking>never closed")).toBe("Answer");
  });
});

describe("the steering inbox", () => {
  test("a harness acknowledges each pending correction in order only once", () => {
    const inbox = new AiSteering();
    const first = steer(AiAgentCommandName.Inject, "one");
    const second = steer(AiAgentCommandName.Redirect, "two");
    inbox.submit(first);
    const received: string[] = [];
    const stop = inbox.observe(item => received.push(aiMessageText(item.message)));
    inbox.submit(second);
    stop();
    inbox.acknowledge(second);
    inbox.acknowledge(first);
    inbox.acknowledge(first);
    expect(received).toEqual(["one", "two"]);
    expect(inbox.takeDelivered()).toEqual([first]);
    expect(inbox.close()).toEqual([second]);
  });

  test("takes what comes in order, hands over a command at a time, and refuses once closed", () => {
    const inbox = new AiSteering();
    const first = steer(AiAgentCommandName.Inject, "one");
    const second = steer(AiAgentCommandName.Redirect, "two", { reason: "why" });
    const third = steer(AiAgentCommandName.Inject, "three");

    expect([first, second, third].map((s) => inbox.submit(s))).toEqual([true, true, true]);

    expect(inbox.has(AiAgentCommandName.Redirect)).toBe(true);
    expect(inbox.unannounced()).toHaveLength(3);
    expect(inbox.take(AiAgentCommandName.Inject)).toEqual([first, third]);
    expect(inbox.has(AiAgentCommandName.Inject)).toBe(false);
    expect(inbox.close()).toEqual([second]);
    expect(inbox.submit(steer(AiAgentCommandName.Inject, "late"))).toBe(false);
  });
});

describe("an inject", () => {
  test("is said before the next model call, and announced accepted then applied", async () => {
    const generator = new ScriptedGenerator(answer("ok"));
    const { step, events } = recordingStep(generator);
    step.steering.submit(steer(AiAgentCommandName.Inject, "also this", { by: "ana", ref: "r-1" }));

    const result = await loop().run(agentContext(), { step });

    const sent = generator.requests[0] && chatTexts(generator.requests[0]);
    expect(sent).toEqual(["Go.", "also this"]);
    expect(result.status).toBe(AiTurnOutcome.Completed);
    const control = events.filter((event) => event.kind.startsWith("control."));
    expect(control.map((event) => event.kind)).toEqual(["control.accepted", "control.applied"]);
    const applied = eventsOf(events, "control.applied")[0];
    expect([applied?.atBoundary, applied?.by, applied?.ref]).toEqual(["before_model", "ana", "r-1"]);
  });

  test("an answer given while one waits is never final: the node goes again with it said first", async () => {
    let step: AiGraphStep | null = null;
    class Injecting extends ScriptedGenerator {
      override generate(request: ChatRequest): Promise<Scripted> {
        if (this.calls === 0 && step !== null) {
          step.steering.submit(steer(AiAgentCommandName.Inject, "wait, also this"));
        }
        return super.generate(request);
      }
    }
    const generator = new Injecting(answer("first"), answer("second"));
    const recorded = recordingStep(generator, { extra: { stream: false } });
    step = recorded.step;

    const result = await loop().run(agentContext(), { step });

    expect(generator.calls).toBe(2);
    expect(generator.requests[1] && chatTexts(generator.requests[1]).at(-1)).toBe("wait, also this");
    expect(aiMessageText(result.context.turn.messages.filter((m) => m.role === AiRole.ASSISTANT).at(-1)!)).toBe("second");
    const entered = eventsOf(recorded.events, "graph.entered").map((event) => `${event.node} via ${event.enteredBy}`);
    expect(entered).toContain("generate via steered");
  });

  test("one that never found a boundary is rejected when the turn ends", async () => {
    const { step, events } = recordingStep();
    class Quiet extends AiNode {
      async run(): Promise<AiNodeOutput> {
        step.steering.submit(steer(AiAgentCommandName.Inject, "too late", { ref: "r-9" }));
        return AiNodeOutput.success();
      }
    }
    const node = new Quiet("custom.quiet");

    await new AiGraph("custom.test", { entry: node, closer: CLOSE, nodes: [node.transitions(to(END.completed))] }).run(
      agentContext(),
      { step },
    );

    const rejected = eventsOf(events, "control.rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.ref).toBe("r-9");
    expect(rejected[0]?.reason).toBe("the turn ended completed before the steer could be applied");
  });
});

describe("an inject during a tool batch", () => {
  class Long extends FakeRuntime {
    killed = false;
    constructor(private readonly steering: AiSteering, private readonly text: string) {
      super(() => aiToolCompleted("unused"));
    }
    override async invoke(call: AiToolInvocation) {
      this.invoked.push(call.tool);
      this.steering.submit(steer(AiAgentCommandName.Inject, this.text));
      return await new Promise<ReturnType<typeof aiToolCompleted>>((resolve) => {
        call.signal?.addEventListener("abort", () => {
          this.killed = true;
          resolve(aiToolCompleted("killed"));
        });
      });
    }
  }

  test("without a job host, stops the running command, answers it as interrupted, and says the message right away", async () => {
    const steering = new AiSteering();
    const runtime = new Long(steering, "how is the progress?");
    const generator = new ScriptedGenerator(toolCall("lookup"), answer("Here is the progress."));

    const { result } = await runDefault(runtime, generator, { steering });

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(runtime.killed).toBe(true);
    expect(generator.calls).toBe(2);
    const second = generator.requests[1]?.messages ?? [];
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"]);
    expect(JSON.stringify(second[2])).toContain("interrupted: the person sent a new message");
    expect(generator.requests[1] && chatTexts(generator.requests[1]).at(-1)).toBe("how is the progress?");
  });

  test("with a job host, moves the running call into the background, interrupts unstarted queued calls, and settles the job later", async () => {
    const steering = new AiSteering();
    const jobs = new AiJobs();
    let aborted = false;
    const { promise: done, resolve: finish } = Promise.withResolvers<string>();
    class Gated extends FakeRuntime {
      constructor() {
        super(() => aiToolCompleted("unused"));
      }
      override async invoke(call: AiToolInvocation) {
        this.invoked.push(call.tool);
        call.signal?.addEventListener("abort", () => {
          aborted = true;
        });
        steering.submit(steer(AiAgentCommandName.Inject, "move on for now"));
        return aiToolCompleted(await done);
      }
    }
    const runtime = new Gated();
    const twoCalls = AiTurnSchema.parse({
      message: {
        id: null,
        role: AiRole.ASSISTANT,
        content: [
          { kind: "tool_use", toolUseId: "tu-1", name: "lookup", input: {} },
          { kind: "tool_use", toolUseId: "tu-2", name: "lookup", input: {} },
        ],
      },
      stopReason: AiStopReason.ToolUse,
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const generator = new ScriptedGenerator(
      twoCalls,
      answer("Moved on while it runs."),
    );

    const { result, events } = await runDefault(
      runtime,
      generator,
      { steering, jobs, maxConcurrentTools: 1 },
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(aborted).toBe(false);
    expect(runtime.invoked).toEqual(["lookup"]);
    expect(await jobs.running()).toBe(1);
    const second = generator.requests[1]?.messages ?? [];
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "tool", "tool", "user"]);
    expect(JSON.stringify(second[2])).toContain("Moved running lookup call into background job");
    expect(JSON.stringify(second[3])).toContain("interrupted: the person sent a new message");
    expect(generator.requests[1] && chatTexts(generator.requests[1]).at(-1)).toBe("move on for now");
    expect(events.some((event) => event.kind === "tool.result")).toBe(true);

    const settled: string[] = [];
    jobs.onSettled((job) => void settled.push(`${job.tool}:${job.state}:${job.output}`));
    finish("lookup complete");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await jobs.running()).toBe(0);
    expect(settled).toEqual(["lookup:succeeded:lookup complete"]);
  });

  test("cancelling a detached background job aborts the underlying tool call", async () => {
    const steering = new AiSteering();
    const jobs = new AiJobs();
    let aborted = false;
    class Hanging extends FakeRuntime {
      constructor() {
        super(() => aiToolCompleted("unused"));
      }
      override async invoke(call: AiToolInvocation) {
        this.invoked.push(call.tool);
        steering.submit(steer(AiAgentCommandName.Inject, "check something else"));
        return await new Promise<ReturnType<typeof aiToolCompleted>>((resolve) => {
          call.signal?.addEventListener("abort", () => {
            aborted = true;
            resolve(aiToolCompleted("canceled"));
          });
        });
      }
    }
    const runtime = new Hanging();
    const generator = new ScriptedGenerator(toolCall("lookup"), answer("Checking."));
    await runDefault(runtime, generator, { steering, jobs });
    expect(aborted).toBe(false);
    const toolMessage = JSON.stringify(generator.requests[1]?.messages[2]);
    const jobId = /j_[0-9a-f]{12}/.exec(toolMessage)?.[0]!;
    expect((await jobs.get(jobId))?.state).toBe(AiJobState.Running);
    await jobs.cancel(jobId, "stopped by person");
    expect(aborted).toBe(true);
    expect((await jobs.get(jobId))?.state).toBe(AiJobState.Canceled);
  });

  test("a background job result or service inject does not interrupt or detach a running foreground tool", async () => {
    const steering = new AiSteering();
    const jobs = new AiJobs();
    let aborted = false;
    const serviceCaller = AiCallerSchema.parse({ id: "subagent-1", kind: AiCallerKind.Service });
    class Steady extends FakeRuntime {
      constructor() {
        super(() => aiToolCompleted("unused"));
      }
      override async invoke(call: AiToolInvocation) {
        this.invoked.push(call.tool);
        call.signal?.addEventListener("abort", () => {
          aborted = true;
        });
        // A service/sub-agent inject arrives while the tool is running: it must wait, not interrupt.
        const msg = aiMessageWithCaller(aiMessageFromText(AiRole.USER, "sub-agent finished"), serviceCaller);
        steering.submit(aiSteer(AiAgentCommandName.Inject, msg));
        await new Promise((resolve) => setTimeout(resolve, 15));
        return aiToolCompleted("foreground finished");
      }
    }
    const runtime = new Steady();
    const generator = new ScriptedGenerator(toolCall("lookup"), answer("Both done."));
    const { result } = await runDefault(runtime, generator, { steering, jobs });

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(aborted).toBe(false);
    expect(await jobs.running()).toBe(0);
    const second = generator.requests[1]?.messages ?? [];
    expect(JSON.stringify(second[2])).toContain("foreground finished");
    expect(generator.requests[1] && chatTexts(generator.requests[1]).at(-1)).toBe("sub-agent finished");
    expect(AiTurnJobs).toBeDefined();
  });
});

describe("a redirect", () => {
  test("abandons the open calls, says the new message, and goes back to the entry", async () => {
    class Once extends AiNode {
      runs = 0;

      override readonly spends: boolean = true;

      async run(): Promise<AiNodeOutput> {
        this.runs += 1;
        return AiNodeOutput.success([(this.runs === 1 ? toolCall("lookup") : answer("Fresh start.")).message]);
      }
    }
    const node = new Once("custom.once");
    const graph = new AiGraph("custom.test", { entry: node, closer: CLOSE, nodes: [node.transitions(to(END.completed))] });
    const { step, events } = recordingStep();
    step.steering.submit(steer(AiAgentCommandName.Redirect, "do this instead", { reason: "changed my mind" }));

    const result = await graph.run(agentContext(), { step });

    expect(node.runs).toBe(2);
    expect(result.status).toBe(AiTurnOutcome.Completed);
    const roles = result.context.turn.messages.map((m) => m.role.value);
    expect(roles).toEqual(["user", "assistant", "tool", "step", "user", "assistant"]);
    const tool = result.context.turn.messages.find((m) => m.role === AiRole.TOOL);
    expect(tool?.content[0]).toMatchObject({ output: "redirected: changed my mind", isError: true });
    const applied = eventsOf(events, "control.applied")[0];
    expect(applied?.atBoundary).toBe("after_node");
    const entered = eventsOf(events, "graph.entered").map((event) => `${event.node} via ${event.enteredBy}`);
    expect(entered).toContain("custom.once via redirect");
  });
});
