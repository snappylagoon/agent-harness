import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";

const agent = { id: "x", origin: "user", revision: "r" };

describe("the catalogue commands that remove, read standard input or write files", () => {
  test.each([
    ["agents", "researcher"],
    ["user-prompts", "review"],
  ])("%s rm asks first and declining makes no call", async (group, name) => {
    const no = await cli([group, "rm", name, ...SERVER], { stdin: ["n"] });
    expect(no.code).toBe(2);
    expect(no.fake.calls).toEqual([]);
  });

  test.each([
    ["agents", "agents.save", { yaml: "agent: x" }, { agent }],
    ["user-prompts", "user_prompts.save", { text: "agent: x" }, { prompt: { id: "x", name: "x" } }],
  ])("%s save reads the body from standard input", async (group, method, params, answer) => {
    const script: Script = { [method]: answer };
    const { code, fake } = await cli([group, "save", "--in", "-", ...SERVER], { script, stdin: ["agent: x"] });
    expect(code).toBe(0);
    expect(fake.calls[0]!.params).toEqual(params);
  });

  test("agents save without --in, and with a bad --scope, is a usage error", async () => {
    expect((await cli(["agents", "save", ...SERVER])).code).toBe(2);
    expect((await cli(["agents", "save", "--in", "-", "--scope", "world", ...SERVER], { stdin: ["agent: x"] })).code).toBe(2);
  });

  test("agents save sends a JSON object as the definition", async () => {
    const { fake } = await cli(["agents", "save", "--in", "-", ...SERVER], { script: { "agents.save": { agent } }, stdin: ['{"agent":"x"}'] });
    expect(fake.calls[0]!.params).toEqual({ definition: { agent: "x" } });
  });

  test("skills export --out writes the decoded zip", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "agha-")), "review.zip");
    const script: Script = { "skills.export": { fileName: "review.zip", format: "zip", text: null, data: Buffer.from([1, 2, 3]).toString("base64") } };
    const { code } = await cli(["skills", "export", "review", "--out", out, ...SERVER], { script });
    expect(code).toBe(0);
    expect([...readFileSync(out)]).toEqual([1, 2, 3]);
  });

  test("agents export without --out prints the YAML and notes what stayed a reference", async () => {
    const script: Script = { "agents.export": { yaml: "agent: x\n", fileName: "x.agent.yaml", inlined: [], omitted: [{ name: "s", reason: "too big" }] } };
    const { out, err } = await cli(["agents", "export", "x", ...SERVER], { script });
    expect(out).toContain("agent: x");
    expect(err).toContain("skill s stayed a reference: too big");
  });
});
