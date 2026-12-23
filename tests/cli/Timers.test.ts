import { describe, expect, test } from "bun:test";

import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";

const BASE = ["timer", "create", "ses_1", "--name", "n", "--template", "t"];

describe("timer create: one schedule", () => {
  test.each([
    ["none", []],
    ["two", ["--at", "2030-01-01T00:00:00Z", "--every", "60"]],
    ["every under 60", ["--every", "30"]],
    ["starts-at with cron", ["--cron", "* * * * *", "--starts-at", "2030-01-01T00:00:00Z"]],
    ["timezone with at", ["--at", "2030-01-01T00:00:00Z", "--timezone", "UTC"]],
  ])("%s is a usage error with no call", async (_name, flags) => {
    const run = await cli([...BASE, ...flags, ...SERVER], { script: {} });
    expect(run.code).toBe(2);
    expect(run.fake.calls).toEqual([]);
  });

  test("a bad access level is a usage error", async () => {
    const run = await cli([...BASE, "--every", "60", "--access", "root", ...SERVER], { script: {} });
    expect(run.code).toBe(2);
  });

  test.each([
    ["at", ["--at", "2030-01-01T00:00:00Z"], { kind: "at", at: "2030-01-01T00:00:00Z" }],
    ["every", ["--every", "90", "--starts-at", "2030-01-01T00:00:00Z"], { kind: "every", every_seconds: 90, starts_at: "2030-01-01T00:00:00Z" }],
    ["cron", ["--cron", "0 9 * * 1-5", "--timezone", "Europe/Lisbon"], { kind: "cron", expression: "0 9 * * 1-5", timezone: "Europe/Lisbon" }],
  ])("%s sends the schedule as written", async (_name, flags, schedule) => {
    const script = { "timers.create": {} } as Script;
    const run = await cli([...BASE, ...flags, "--tool", "read_file", ...SERVER], { script });
    const call = run.fake.calls.find((c) => c.method === "timers.create");
    expect(call?.params).toMatchObject({ session_id: "ses_1", schedule, tools: ["read_file"], access: "read" });
  });
});

describe("timer change commands", () => {
  test.each(["pause", "resume", "cancel"])("%s calls timers.%s once", async (verb) => {
    const method = `timers.${verb}`;
    const run = await cli(["timer", verb, "tmr_1", ...SERVER], { script: { [method]: {} } as Script });
    expect(run.fake.calls.map((c) => c.method)).toEqual([method]);
  });
});
