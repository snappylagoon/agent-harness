import { describe, expect, test } from "bun:test";

import { AiJobs } from "@agent-harness/agent/tools/JobsMemory";

describe("AiJobs.running", () => {
  test.each([
    { subAgents: undefined, expected: 2 },
    { subAgents: true, expected: 1 },
  ])("counts running jobs with subAgents $subAgents", async ({ subAgents, expected }) => {
    const jobs = new AiJobs();
    const never = (signal: AbortSignal) => new Promise<string>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("x"))));
    await jobs.start({ tool: "a", callId: "1", caller: null, run: never });
    const sub = await jobs.start({ tool: "b", callId: "2", caller: null, childSessionId: "s1", run: never });
    expect(await jobs.running(subAgents === undefined ? undefined : { subAgents })).toBe(expected);
    await jobs.cancel(sub.id);
    expect(await jobs.running({ subAgents: true })).toBe(0);
    await jobs.shutdown();
  });
});
