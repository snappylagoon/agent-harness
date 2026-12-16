import { describe, expect, test } from "bun:test";

import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";

// Every destructive command of the operations groups asks first, and a refusal is a usage error that makes no call.
const DESTRUCTIVE: readonly (readonly [string, readonly string[], string])[] = [
  ["folders rm", ["folders", "rm", "/srv/data"], "workspace.folders.remove"],
  ["files rm", ["files", "rm", "fil_1"], "files.delete"],
  ["jobs cancel", ["jobs", "cancel", "job_1"], "jobs.cancel"],
  ["queue rm", ["queue", "rm", "ses_1", "req_2"], "turns.queue.withdraw"],
  ["memory rm", ["memory", "rm", "ses_1", "mem_1"], "memory.facts.remove"],
  ["memory tombstones lift", ["memory", "tombstones", "lift", "tmb_1"], "memory.admin.tombstones.lift"],
  ["memory labels rm", ["memory", "labels", "rm", "lbl_1", "--strip"], "memory.labels.delete"],
  ["tool-groups rm", ["tool-groups", "rm", "browsing"], "tool_groups.delete"],
  ["browser-profiles delete", ["browser-profiles", "delete", "allowlist"], "browser_profiles.delete"],
];

describe("destructive commands ask first", () => {
  test.each(DESTRUCTIVE)("%s: a refusal makes no call", async (_name, argv) => {
    for (const answer of ["n", "", "whatever"]) {
      const run = await cli([...argv, ...SERVER], { script: {}, stdin: [answer] });
      expect(run.code).toBe(2);
      expect(run.fake.calls).toEqual([]);
    }
  });

  test.each(DESTRUCTIVE)("%s: answering y calls the server once", async (_name, argv, method) => {
    const script = { [method]: {} } as Script;
    const run = await cli([...argv, ...SERVER], { script, stdin: ["y"] });
    expect(run.fake.calls.map((c) => c.method)).toEqual([method]);
  });

  test.each(DESTRUCTIVE)("%s: no input and no --yes is a usage error", async (_name, argv) => {
    const run = await cli([...argv, ...SERVER], { script: {} });
    expect(run.code).toBe(2);
    expect(run.fake.calls).toEqual([]);
  });
});
