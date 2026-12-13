import { describe, expect, test } from "bun:test";
import { z } from "zod";

import { aiMessageText } from "@agent-harness/core/Messages";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { executeTurn } from "@agent-harness/sessions/services/SessionTurns";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { ann, freshEnv, until } from "./ServicesCSupport";

/** A background tool whose work waits for `release()`, then returns `output`. */
function report(output = "report: 42 rows") {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const declared = tool({
    name: "run_report",
    description: "Builds the report. It takes a long time.",
    input: z.object({}),
    access: AiToolAccess.Read,
    background: true,
    run: async () => {
      await gate;
      return output;
    },
  });
  return { declared, release };
}

async function jobsOf(world: Awaited<ReturnType<typeof freshEnv>>) {
  return await world.uow.jobs.listBySession(world.session.id, {});
}

describe("a background tool, run by a real agent in a session", () => {
  test("the turn ends without waiting; the job's end is delivered as a continuation of that turn, which the model answers", async () => {
    const { declared, release } = report();
    const model = new ScriptedGenerator(
      toolCall("run_report"),
      answer("It is running; I will tell you when it is done."),
      answer("The report is ready: 42 rows."),
    );
    const ran: Promise<unknown>[] = [];
    const world = await freshEnv(model, { tools: [declared] }, (env, turnId) => {
      ran.push(Promise.resolve(executeTurn(env, { turnId, worker: "w1" })));
    });

    const first = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "Build the report." });
    await world.uow.commit();
    // the turn is over, and did not wait for the job
    expect(first.turn.state).toBe("final_answer");
    const [running] = await jobsOf(world);
    expect(running).toMatchObject({ tool: "run_report", state: "running", turnId: first.turn.id });
    // the model was told the handle, not a result
    const toolResultSeen = JSON.stringify(model.requests[1]!.messages);
    expect(toolResultSeen).toContain(`Started job ${running!.id}`);

    release();
    await until(async () => {
      const [job] = await jobsOf(world);
      return job?.deliveredAt != null && job.delivery !== null /* the claim commits first, the delivery after: wait for both */;
    });
    const [done] = await jobsOf(world);
    expect(done).toMatchObject({ state: "succeeded", output: "report: 42 rows", delivery: "continuation" });
    expect(done!.deliveredTurnId).not.toBeNull();

    // the delivered turn continues the origin turn, and its first message is the job's result
    const continued = await world.uow.turns.get(done!.deliveredTurnId!);
    expect(continued?.continuesTurnId).toBe(first.turn.id);
    // the turn is pending: its message is in its stored request until it runs
    const said = continued!.request?.message;
    expect(typeof said === "string" ? said : aiMessageText(said as never)).toContain(
      `status="done">\nrun_report succeeded\nreport: 42 rows`,
    );

    // the delivery ran the turn itself: nobody calls executeTurn here
    await until(async () => ran.length === 1);
    await Promise.all(ran);
    const after = await world.uow.turns.get(continued!.id);
    expect(after?.state).toBe("final_answer");
    expect(model.calls).toBe(3);
  });

  test("when another turn has happened since, the job's end is a new turn, not a continuation", async () => {
    const { declared, release } = report("report: late");
    const model = new ScriptedGenerator(toolCall("run_report"), answer("Started."), answer("Meanwhile, hello."), answer("The report: late."));
    const world = await freshEnv(model, { tools: [declared] });

    const first = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "Build the report." });
    await world.uow.commit();
    const second = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "Say hello." });
    await world.uow.commit();
    expect(second.turn.id).not.toBe(first.turn.id);

    release();
    await until(async () => {
      const [job] = await jobsOf(world);
      return job?.deliveredAt != null && job.delivery !== null /* the claim commits first, the delivery after: wait for both */;
    });
    const [done] = await jobsOf(world);
    expect(done).toMatchObject({ state: "succeeded", delivery: "new_turn" });
    const triggered = await world.uow.turns.get(done!.deliveredTurnId!);
    expect(triggered?.continuesTurnId ?? null).toBeNull();
    expect(triggered?.id).not.toBe(second.turn.id);
  });

  test("a job cancelled by the person is delivered as canceled, once", async () => {
    const { declared } = report();
    const model = new ScriptedGenerator(toolCall("run_report"), answer("Started."), answer("It was cancelled."));
    const world = await freshEnv(model, { tools: [declared] });
    const first = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "Build the report." });
    await world.uow.commit();
    expect(first.turn.state).toBe("final_answer");
    const [job] = await jobsOf(world);

    const { cancelJob } = await import("@agent-harness/sessions/services/SessionJobs");
    const out = await cancelJob(world.env, { caller: ann, jobId: job!.id });
    expect(out.canceled).toBe(true);
    await until(async () => {
      const [again] = await jobsOf(world);
      return again?.deliveredAt != null && again.delivery !== null /* the claim commits first, the delivery after: wait for both */;
    });
    const [done] = await jobsOf(world);
    expect(done).toMatchObject({ state: "canceled" });
    const delivered = await world.uow.turns.get(done!.deliveredTurnId!);
    const text = delivered!.request?.message;
    expect(typeof text === "string" ? text : aiMessageText(text as never)).toContain("canceled");
  });
});
