import { expect } from "bun:test";

import { chatSaid } from "../agent/EngineSupport";
import { jobResultText } from "@agent-harness/agent/tools/Jobs";
import type { AiJobRecord } from "@agent-harness/agent/tools/Jobs";
import { steps } from "./Steps";
import { World } from "./World";

// ── background jobs, on our own loop with a scripted model ──────────────────

/** Everything the model was sent, as text: each message's text, and each request's messages as JSON (tool results are blocks). */
const sentToModel = (world: World): string[] =>
  (world.generator?.requests ?? []).flatMap((request) => [
    ...chatSaid(request).map((said) => said.text),
    JSON.stringify(request.messages),
  ]);

const handleOf = (world: World): string => {
  // the job's own announcement is the id on every harness and provider; a scripted model's requests are the fallback
  const started = world.events.find((event) => event.kind === "job.started") as { jobId?: string } | undefined;
  if (started?.jobId !== undefined) {
    return started.jobId;
  }
  for (const text of sentToModel(world)) {
    const found = /j_[0-9a-f]{12}/.exec(text)?.[0];
    if (found !== undefined) {
      return found;
    }
  }
  throw new Error("the model was never handed a job handle");
};

async function settleSoon(world: World): Promise<AiJobRecord> {
  for (let waited = 0; waited < 1000 && world.settledJobs.length === 0; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const job = world.settledJobs.at(-1);
  if (job === undefined) {
    throw new Error("no job settled");
  }
  return job;
}

steps.step("the job will finish with {string} while the turn is still running", (world: World, output: string) => {
  world.endJobDuringTurn = output;
});

steps.step("the job finishes with {string}", async (world: World, output: string) => {
  world.jobWork.resolve(output);
  await settleSoon(world);
});

steps.step("I ask {string} and the person stops the turn while it runs", async (world: World, prompt: string) => {
  await world.ask(prompt, { cancelAfterMs: 50 });
});

steps.step("the model was handed a job handle for {string}", (world: World, tool: string) => {
  expect(sentToModel(world).some((seen) => new RegExp(`Started job j_[0-9a-f]{12} for ${tool}`).test(seen))).toBe(true);
});

steps.step("the job is still running", async (world: World) => {
  const job = await world.agent!.jobs.get(handleOf(world));
  expect(job?.state).toBe("running");
  expect(world.jobAborted).toBe(false);
});

steps.step("the model was told {string} before its last call", (world: World, text: string) => {
  const last = chatSaid(world.generator!.requests.at(-1)!).map((said) => said.text);
  expect(last.some((seen) => seen.startsWith("<delegate_result ") && seen.includes(text))).toBe(true);
});

steps.step("the app was told the job {word} with {string}", async (world: World, state: string, output: string) => {
  const job = await settleSoon(world);
  expect<string>(job.state).toBe(state);
  expect(job.output ?? job.error).toBe(output);
});

steps.step("the app continues the conversation with the job's result", async (world: World) => {
  const job = await settleSoon(world);
  const run = world.agent!.deliverJob(job, world.last);
  run.onEvent((event) => void world.events.push(event));
  world.responses.push(await run);
});

steps.step("the model was told the job's result when the conversation continued", async (world: World) => {
  const job = await settleSoon(world);
  const last = chatSaid(world.generator!.requests.at(-1)!).map((said) => said.text);
  expect(last).toContain(jobResultText(job));
});

steps.step("I cancel the job", async (world: World) => {
  expect(await world.agent!.jobs.cancel(handleOf(world), "no longer needed")).toBe(true);
});

steps.step("the job was canceled", async (world: World) => {
  const job = await world.agent!.jobs.get(handleOf(world));
  expect(job?.state).toBe("canceled");
  expect(job?.error).toBe("no longer needed");
  expect(world.jobAborted).toBe(true);
});

steps.step("the deploy ran for {string}", async (world: World, target: string) => {
  for (let waited = 0; waited < 1000 && world.deployed.length === 0; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(world.deployed).toContain(target);
});

steps.step("nothing was deployed", async (world: World) => {
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(world.deployed).toEqual([]);
});
