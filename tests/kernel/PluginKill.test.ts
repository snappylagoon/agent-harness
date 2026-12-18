import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { KILL_ORDER, KillStage, PluginTrust, bootHarness, definePlugin, killPlan } from "@agent-harness/kernel";

// The kill order, the global kill flag (docs/PLUGIN_CAPABILITIES.md, "Safe mode, kill switch, audit").

const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const idle = { name: "idle", apply(): void {} };
const tool = definePlugin({
  name: "tool-plugin",
  inject: ["tools"],
  apply(ctx) {
    ctx.tools.register("t", { name: "t" } as never, ctx);
  },
});
const tier = (user: readonly string[]) => ({ get: () => null, trust: (id: string) => (user.includes(id) ? PluginTrust.User : PluginTrust.Bundled) });
const boot = (rows: string[], user: string[] = []) =>
  bootHarness({ plugins: rows.map((id) => ({ id, module: "cordis:idle" })), baseUrl, builtins: { idle, tool }, grants: tier(user), safeMode: false });

describe("killPlan", () => {
  const table: { given: KillStage[]; plan: KillStage[] }[] = [
    { given: [], plan: [] },
    { given: [KillStage.Services, KillStage.Hooks], plan: [KillStage.Hooks, KillStage.Services] },
    { given: [KillStage.TurnTools, KillStage.TurnTools, KillStage.Hooks], plan: [KillStage.Hooks, KillStage.TurnTools] },
    { given: [...KILL_ORDER].reverse(), plan: [...KILL_ORDER] },
  ];
  for (const { given, plan } of table) {
    test(`${given.join(",") || "nothing"} runs as ${plan.join(",") || "nothing"}`, () => {
      expect(killPlan(given)).toEqual(plan);
    });
  }
});

describe("kill of one plugin", () => {
  test("stages run hooks, turn_tools, services, then the row is disabled", async () => {
    const kernel = await boot(["p"]);
    const seen: string[] = [];
    for (const stage of [KillStage.Services, KillStage.TurnTools, KillStage.Hooks]) {
      kernel.registerKillStage(stage, (id) => void seen.push(`${stage}:${id}`));
    }
    const report = await kernel.kill("p");
    expect(seen).toEqual(["hooks:p", "turn_tools:p", "services:p"]);
    expect(report.stages.map((entry) => entry.stage)).toEqual([...KILL_ORDER]);
    expect(kernel.snapshot().plugins[0]).toMatchObject({ id: "p", enabled: false, status: "disabled" });
    await kernel.dispose();
  });

  test("a throwing stage is recorded and the later stages still run", async () => {
    const kernel = await boot(["p"]);
    const seen: string[] = [];
    kernel.registerKillStage(KillStage.Hooks, () => {
      throw new Error("boom");
    });
    kernel.registerKillStage(KillStage.TurnTools, (id) => void seen.push(id));
    const report = await kernel.kill("p");
    expect(report.stages).toEqual([{ stage: KillStage.Hooks, error: "boom" }, { stage: KillStage.TurnTools }]);
    expect(seen).toEqual(["p"]);
    expect(kernel.snapshot().plugins[0]?.enabled).toBe(false);
    await kernel.dispose();
  });

  test("a disposed handler no longer runs", async () => {
    const kernel = await boot(["p"]);
    const seen: string[] = [];
    kernel.registerKillStage(KillStage.Hooks, (id) => void seen.push(id))();
    await kernel.kill("p");
    expect(seen).toEqual([]);
    await kernel.dispose();
  });

  test("a missing id throws", async () => {
    const kernel = await boot([]);
    await expect(kernel.kill("nope")).rejects.toThrow(/not mounted/);
    await kernel.dispose();
  });
});

describe("global kill", () => {
  test("it stops the hooks of non-bundled plugins once and spares bundled ones", async () => {
    const kernel = await boot(["b", "u"], ["u"]);
    const stopped: string[] = [];
    kernel.registerKillStage(KillStage.Hooks, (id) => void stopped.push(id));
    await kernel.setGlobalKill(true);
    await kernel.setGlobalKill(true);
    expect(kernel.globalKill()).toBe(true);
    expect(stopped).toEqual(["u"]);
    await kernel.setGlobalKill(false);
    expect(kernel.globalKill()).toBe(false);
    expect(stopped).toEqual(["u"]);
    await kernel.dispose();
  });

  test("a non-bundled register is refused with capability_denied; a bundled one passes", async () => {
    const kernel = await boot([], ["u"]);
    await kernel.setGlobalKill(true);
    const asOwner = (id: string) => Object.assign(Object.create(kernel.root), { fiber: { entry: { id } }, effect: () => undefined });
    const add = (id: string, owner: string) => kernel.root.tools.register(id, { name: id } as never, asOwner(owner));
    expect(() => add("x", "u")).toThrow(expect.objectContaining({ code: AiErrorCode.CapabilityDenied }));
    expect(() => add("y", "b")).not.toThrow();
    await kernel.dispose();
  });

  test("a non-bundled mount is refused while it is on; a bundled mount works", async () => {
    const kernel = await boot([], ["u"]);
    await kernel.setGlobalKill(true);
    await expect(kernel.mount({ id: "u", module: "cordis:idle" })).rejects.toMatchObject({ code: AiErrorCode.CapabilityDenied });
    await kernel.mount({ id: "b", module: "cordis:idle" });
    expect(kernel.snapshot().plugins.find((row) => row.id === "b")?.status).toBe("active");
    await kernel.dispose();
  });
});
