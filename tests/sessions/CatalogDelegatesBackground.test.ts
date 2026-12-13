import { describe, expect, test } from "bun:test";

import { DELEGATE_CAP_REACHED_CODE } from "@agent-harness/agent/Delegates";
import type { AiDelegate } from "@agent-harness/agent/Delegates";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { listJobs } from "@agent-harness/sessions/services/SessionJobs";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { gated, hostOf, jobWorld, runningTurn } from "./JobsSupport";
import { ScriptedGenerator, SlowModel, ann, answer, childrenOfLead, delegateAgent, subAgentWorld, toolCall, until } from "./SubAgentSupport";

// A catalog delegate as `catalogDelegates` builds it: background, with a running cap (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.2a).

const helper = (maxRunning: number | undefined, delayMs = 400): AiDelegate => ({
  name: "explorer",
  description: "Looks around.",
  background: true,
  ...(maxRunning === undefined ? {} : { maxRunning }),
  agent: delegateAgent("explorer", new SlowModel(delayMs, answer("a"), answer("b"), answer("c"), answer("d"))),
});

const call = (id: string) => toolCall("explorer", { id, input: { task: `look ${id}` } });

describe("a background catalog delegate", () => {
  test("the call returns the handle and the child session at once, and the job ends succeeded later", async () => {
    const world = await subAgentWorld([call("t1"), answer("started")], () => [helper(undefined)]);
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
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
  test("a call past maxRunning is refused with the cap code and makes no session", async () => {
    const lead = new ScriptedGenerator(call("t1"), call("t2"), call("t3"), answer("three asked"));
    const world = await subAgentWorld([], () => [helper(2)], { lead });
    const first = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const calls = await world.uow.toolCalls.ofTurn(first.turn.id);
    const results = calls.map((row) => JSON.stringify(row.call.result));
    expect(results.filter((text) => text.includes(DELEGATE_CAP_REACHED_CODE))).toHaveLength(1);
    expect(results[2]).toContain(DELEGATE_CAP_REACHED_CODE);
    expect(await childrenOfLead(world)).toHaveLength(2);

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
  test.each([
    { cap: undefined, refused: 0 },
    { cap: 2, refused: 1 },
  ])("a cap of $cap refuses $refused of three calls", async ({ cap, refused }) => {
    const lead = new ScriptedGenerator(call("t1"), call("t2"), call("t3"), answer("three asked"));
    const world = await subAgentWorld([], () => [helper(cap)], { lead });
    const first = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const results = (await world.uow.toolCalls.ofTurn(first.turn.id)).map((row) => JSON.stringify(row.call.result));
    expect(results.filter((text) => text.includes(DELEGATE_CAP_REACHED_CODE))).toHaveLength(refused);
  });

  test("an unset session limit parses to no cap", () => {
    expect(SessionConfigSchema.parse({ limits: {} }).limits?.maxRunningDelegates).toBeUndefined();
  });
});
