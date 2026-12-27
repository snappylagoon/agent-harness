import { describe, expect, test } from "bun:test";

import { DELEGATE_CAP_REACHED_CODE } from "@agent-harness/agent/Delegates";
import type { AiDelegate } from "@agent-harness/agent/Delegates";
import { CATALOG_TOOLS } from "@agent-harness/core";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { listJobs } from "@agent-harness/sessions/services/SessionJobs";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { gated, hostOf, jobWorld, runningTurn } from "./JobsSupport";
import { ScriptedGenerator, SlowModel, ann, answer, childrenOfLead, delegateAgent, subAgentWorld, toolCall, until } from "./SubAgentSupport";


const helper = (maxRunning: number | undefined, delayMs = 400): AiDelegate => ({
  name: "explorer",
  description: "Looks around.",
  background: true,
  ...(maxRunning === undefined ? {} : { maxRunning }),
  agent: delegateAgent("explorer", new SlowModel(delayMs, answer("a"), answer("b"), answer("c"), answer("d"))),
});

const call = (id: string) => toolCall("explorer", { id, input: { task: `look ${id}` } });

describe("a background catalog delegate", () => {
  test.each([false, true])("a background job settles with progressive disclosure %s", async (progressive) => {
    const lead = new ScriptedGenerator(
      ...(progressive ? [toolCall(CATALOG_TOOLS.LoadTools, { id: "load", input: { tools: ["explorer"] } })] : []),
      call("t1"),
      answer("started"),
    );
    const world = await subAgentWorld([], () => [helper(undefined)], { lead, progressive });
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(lead.requests[0]?.tools?.some((tool) => "function" in tool && tool.function.name === "explorer")).toBe(!progressive);
    const child = (await childrenOfLead(world))[0]!;
    const result = JSON.stringify((await world.uow.toolCalls.ofTurn(out.turn.id)).find((row) => row.call.name === "explorer")?.call.result);
    expect(result).toContain("Started job");
    expect(result).toContain(child.id);
    const jobs = async () => await listJobs(world.env, { caller: ann, sessionId: world.session.id });
    expect((await jobs())[0]!.state).toBe("running");
    await until(async () => (await jobs())[0]!.state === "succeeded", 30_000);
  });
});

describe("the running cap of background delegates", () => {
  test("a call past maxRunning gets a child session whose turn waits pending, and it runs when a place frees", async () => {
    const lead = new ScriptedGenerator(call("t1"), call("t2"), call("t3"), answer("three asked"));
    const world = await subAgentWorld([], () => [helper(2)], { lead });
    const first = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const results = (await world.uow.toolCalls.ofTurn(first.turn.id)).map((row) => JSON.stringify(row.call.result));
    expect(results.filter((text) => text.includes(DELEGATE_CAP_REACHED_CODE))).toHaveLength(0);
    const children = await childrenOfLead(world);
    expect(children).toHaveLength(3);
    const states = async () => (await Promise.all(children.map(async (child) => (await world.uow.turns.current(child.id))?.state))).sort();
    expect(await states()).toEqual([SessionTurnState.Pending, SessionTurnState.Running, SessionTurnState.Running].sort());
    const jobs = async () => await listJobs(world.env, { caller: ann, sessionId: world.session.id });
    await until(async () => (await jobs()).every((job) => job.state === "succeeded"), 30_000);
    expect((await jobs()).length).toBe(3);
  });
});

describe("SessionJobHost.running", () => {
  test("counts running jobs, only the sub-agent ones when asked, and drops one that ended", async () => {
    const world = await jobWorld();
    const host = hostOf(world, await runningTurn(world));
    const plain = gated();
    const sub = gated();
    await host.start({ tool: "run_tests", callId: "c1", caller: ann, run: plain.run });
    await host.start({ tool: "explorer", callId: "c2", caller: ann, childSessionId: "child-1", run: sub.run });
    expect([await host.running(), await host.running({ subAgents: true })]).toEqual([2, 1]);
    sub.release();
    await until(async () => (await host.running({ subAgents: true })) === 0, 10_000);
    expect(await host.running()).toBe(1);
    plain.release();
    await host.idle();
  });
});

describe("the cap of background delegates is off until it is set", () => {
  test("with no cap all three delegates run at once", async () => {
    const lead = new ScriptedGenerator(call("t1"), call("t2"), call("t3"), answer("three asked"));
    const world = await subAgentWorld([], () => [helper(undefined)], { lead });
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const children = await childrenOfLead(world);
    // Child starts are spaced one gap apart (CHILD_START_GAP_MS), so a child may be pending for a moment; with no cap none stays so.
    const pending = async () => (await Promise.all(children.map(async (child) => (await world.uow.turns.current(child.id))?.state))).includes(SessionTurnState.Pending);
    await until(async () => !(await pending()), 5_000);
    expect(await pending()).toBe(false);
  });

  test("an unset session limit parses to no cap in the settings (the host applies the process default)", () => {
    expect(SessionConfigSchema.parse({ limits: {} }).limits?.maxRunningDelegates).toBeUndefined();
  });
});
