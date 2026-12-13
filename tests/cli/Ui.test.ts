import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

import { SERVER, cli } from "./Support";

const listed = { items: [{ id: "demo", name: "Demo", version: "1.0.0", status: "preview", lastError: null, refusals: [], entries: [{ id: "demo.pin", slot: "s", kind: "button" }], hasModule: false }] };

describe("ui plugins", () => {
  test("ls prints a table of the installed plugins", async () => {
    const run = await cli(["ui", "plugins", "ls", ...SERVER], { script: { "ui.plugins.list": listed } });
    expect(run.code).toBe(0);
    expect(run.out).toContain("demo");
    expect(run.out).toContain("preview");
  });

  test.each([
    { argv: ["install", "./demo"], params: { path: resolve("./demo"), status: "preview" } },
    { argv: ["install", "./demo", "--active"], params: { path: resolve("./demo"), status: "active" } },
  ])("$argv asks the engine to install the folder as the engine reads it", async ({ argv, params }) => {
    const run = await cli(["ui", "plugins", ...argv, ...SERVER], { script: { "ui.plugins.install": { application: "applied", plugin: "demo", version: "1.0.0" } } });
    expect(run.code).toBe(0);
    expect(run.fake.calls[0]!.params).toEqual(params);
  });

  test("a refused install prints the reasons and exits 1", async () => {
    const answer = { application: "failed", problems: ["contract 9 is above this host's contract 3"], refusal: { code: "incompatible", unmet: { contract: { need: 9, have: 3 } } } };
    const run = await cli(["ui", "plugins", "install", "./demo", ...SERVER], { script: { "ui.plugins.install": answer } });
    expect(run.code).toBe(1);
    expect(run.out).toContain("contract 9 is above");
  });

  test.each([
    { verb: "enable", status: "active" },
    { verb: "disable", status: "disabled" },
  ])("$verb sets the status $status", async ({ verb, status }) => {
    const run = await cli(["ui", "plugins", verb, "demo", ...SERVER], { script: { "ui.plugins.set_status": { application: "applied" } } });
    expect(run.code).toBe(0);
    expect(run.fake.calls[0]!.params).toEqual({ id: "demo", status });
  });

  test("restore takes a version number and a bad one is a usage error", async () => {
    const ok = await cli(["ui", "plugins", "restore", "demo", "1", ...SERVER], { script: { "ui.plugins.restore": { application: "applied" } } });
    expect(ok.fake.calls[0]!.params).toEqual({ id: "demo", version: 1 });
    const bad = await cli(["ui", "plugins", "restore", "demo", "x", ...SERVER]);
    expect(bad.code).toBe(2);
  });
});
