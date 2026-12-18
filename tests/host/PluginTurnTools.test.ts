import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { aiToolListEverything } from "@agent-harness/agent";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";

import { pluginTurnToolRows } from "../../packages/host/src/methods/Commands";
import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";

// Plugin turn tools in the host (docs/PLUGIN_CAPABILITIES.md, "Turn tools"): per-turn factories, default closed, fail closed, cleanup once.

const project = mkdtempSync(join(tmpdir(), "host-turn-tools-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const g = globalThis as Record<string, unknown>;
const log = (): string[] => (g["ttLog"] ??= []) as string[];
const config = (value: Record<string, { names: string[]; throws?: boolean; delayMs?: number; hangCleanup?: boolean; rows?: unknown[]; listThrows?: boolean }>): void => void (g["ttConfig"] = value);
beforeEach(() => {
  log().length = 0;
  config({});
});

const GRANT = [PluginCapability.TurnTools];
const session = { id: "s1" };

async function world(ids: string[], allow: Record<string, string[]> | undefined) {
  const plugins = ids.map((id) => ({ id, module: "./fixtures/TurnToolsRecorder.ts" }));
  return await bootHarness({ plugins, baseUrl, reload: { cacheDir: project }, ...(allow === undefined ? {} : { allow }) });
}
const names = async (runtime: { tools(enabled: never): Promise<{ tool: { name: string } }[]> } | undefined): Promise<string[]> =>
  runtime === undefined ? [] : (await runtime.tools(aiToolListEverything() as never)).map((spec) => spec.tool.name);

describe("plugin turn tools in the host", () => {
  test("a grant offers the tool with its owner; unmount withdraws it", async () => {
    config({ p: { names: ["t1"] } });
    const kernel = await world(["p"], { p: GRANT });
    const first = await pluginTurnTools(kernel, session, { turnId: "turn-1" });
    expect(await names(first.runtime)).toEqual(["t1"]);
    expect([...first.owners]).toEqual([["t1", "p"]]);
    await first.runtime?.aclose?.();
    await kernel.unmount("p");
    expect((await pluginTurnTools(kernel, session)).runtime).toBeUndefined();
    await kernel.dispose();
  }, 60_000);

  test("no grant, or the global kill for a plugin that is not bundled: nothing offered and the factory never runs", async () => {
    config({ p: { names: ["t1"] } });
    const closed = await world(["p"], undefined);
    expect((await pluginTurnTools(closed, session)).runtime).toBeUndefined();
    await closed.dispose();
    const killed = await world(["p"], { p: GRANT });
    expect((await pluginTurnTools(killed, session, { enabled: () => false })).runtime).toBeUndefined();
    expect(log()).toEqual([]);
    await killed.dispose();
  }, 60_000);

  test("a tool named like a core tool or another source is dropped, not thrown; plugins never share a name", async () => {
    config({ p: { names: ["bash", "other", "mine", ""] }, q: { names: ["mine", "theirs"] } });
    const kernel = await world(["p", "q"], { p: GRANT, q: GRANT });
    const plugged = await pluginTurnTools(kernel, session, { reserved: new Set(["bash", "other"]) });
    expect(await names(plugged.runtime)).toEqual(["mine", "theirs"]);
    expect([...plugged.owners]).toEqual([["mine", "p"], ["theirs", "q"]]);
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  }, 60_000);

  test("cleanup runs once at close and the signal is aborted; a second close does nothing", async () => {
    config({ p: { names: ["t1"] } });
    const kernel = await world(["p"], { p: GRANT });
    const plugged = await pluginTurnTools(kernel, session, { turnId: "turn-9" });
    await plugged.runtime?.aclose?.();
    await plugged.runtime?.aclose?.();
    expect(log()).toEqual(["factory:p:turn-9", "abort:p", "cleanup:p", "close:p"]);
    await kernel.dispose();
  }, 60_000);

  test("a factory that throws or is too slow drops only its plugin; the turn goes on", async () => {
    const table: [string, Record<string, { names: string[]; throws?: boolean; delayMs?: number }>][] = [
      ["throws", { p: { names: ["t1"] }, q: { names: ["t2"], throws: true } }],
      ["too slow", { p: { names: ["t1"] }, q: { names: ["t2"], delayMs: 400 } }],
    ];
    for (const [, one] of table) {
      log().length = 0;
      config(one);
      const kernel = await world(["p", "q"], { p: GRANT, q: GRANT });
      const reasons: string[] = [];
      const plugged = await pluginTurnTools(kernel, session, { timeoutMs: 100, log: (source) => reasons.push(source) });
      expect(await names(plugged.runtime)).toEqual(["t1"]);
      expect(reasons).toContain("plugin:q");
      await plugged.runtime?.aclose?.();
      await kernel.dispose();
    }
  }, 60_000);

  test("a grant revoked mid-turn denies the next call and never reaches the plugin runtime", async () => {
    config({ p: { names: ["t1"] } });
    const kernel = await world(["p"], { p: GRANT });
    const plugged = await pluginTurnTools(kernel, session);
    await names(plugged.runtime);
    const call = { tool: "t1", enabled: aiToolListEverything() } as never;
    expect((await plugged.runtime?.invoke(call))?.kind).toBe("completed");
    await kernel.unmount("p");
    const denied = await plugged.runtime?.invoke(call);
    expect(denied?.kind).toBe("failed");
    expect(JSON.stringify(denied)).toContain(AiErrorCode.CapabilityDenied);
    expect(log().filter((line) => line === "invoke:p")).toHaveLength(1);
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  }, 60_000);

  test("a cleanup that never returns is bounded, logged, and the runtime close still runs", async () => {
    config({ p: { names: ["t1"], hangCleanup: true } });
    const kernel = await world(["p"], { p: GRANT });
    const reasons: [string, string][] = [];
    const plugged = await pluginTurnTools(kernel, session, { cleanupTimeoutMs: 50, log: (source, reason) => reasons.push([source, reason]) });
    const started = Date.now();
    await plugged.runtime?.aclose?.();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(reasons.some(([source, reason]) => source === "plugin:p" && reason.includes("timed out"))).toBe(true);
    expect(log()).toContain("close:p");
    await kernel.dispose();
  }, 60_000);

  test("the list query: a session asks its id, no session with a caller asks the project roots, a failing project list or no caller asks no project", async () => {
    config({ p: { names: [], rows: [] } });
    const kernel = await world(["p"], { p: GRANT });
    const caller = { id: "ann" } as never;
    const projects = async () => [{ rootPath: "/p/one" }, { rootPath: "/p/two" }];
    const cases: [string, Parameters<typeof pluginTurnToolRows>[1], unknown, () => Promise<unknown>, unknown][] = [
      ["a session", "s-1", caller, projects, { sessionId: "s-1" }],
      ["no session, a caller", null, caller, projects, { projectRoots: ["/p/one", "/p/two"] }],
      ["no session, a failing project list", null, caller, async () => Promise.reject(new Error("no")), { projectRoot: null }],
      ["no session, no caller", null, undefined, projects, { projectRoot: null }],
    ];
    for (const [, sessionId, who, listProjects, expected] of cases) {
      (g["ttQueries"] as unknown[]).length = 0;
      await pluginTurnToolRows({ kernel, listProjects } as never, sessionId, who as never);
      expect(g["ttQueries"]).toEqual([expected]);
    }
    await kernel.dispose();
  }, 60_000);

  test("list rows come from live granted entries (a throwing list gives none); toolsEnabled filters the union and the call", async () => {
    const row = { name: "r1", description: "d", access: "read", scope: "user", skill: "sk" };
    const listed: [string, Record<string, { names: string[]; rows?: unknown[]; listThrows?: boolean }>, Record<string, string[]> | undefined, unknown[]][] = [
      ["granted rows, tagged with the plugin", { p: { names: [], rows: [row] } }, { p: GRANT }, [{ plugin: "p", row }]],
      ["a throwing list gives no rows", { p: { names: [], listThrows: true } }, { p: GRANT }, []],
      ["no grant gives no rows", { p: { names: [], rows: [row] } }, undefined, []],
    ];
    for (const [, one, allow, expected] of listed) {
      config(one);
      const kernel = await world(["p"], allow);
      expect(await pluginTurnToolRows({ kernel } as never, null)).toEqual(expected);
      await kernel.dispose();
    }
    const filtered: [string, readonly string[] | null, string[], number][] = [
      ["narrow list", ["t1"], ["t1"], 0],
      ["null keeps all", null, ["t1", "t2"], 1],
    ];
    for (const [, toolsEnabled, shown, hiddenInvokes] of filtered) {
      log().length = 0;
      config({ p: { names: ["t1", "t2"] } });
      const kernel = await world(["p"], { p: GRANT });
      const plugged = await pluginTurnTools(kernel, session, { toolsEnabled });
      expect(await names(plugged.runtime)).toEqual(shown);
      expect([...plugged.owners.keys()]).toEqual(shown);
      await plugged.runtime?.invoke({ tool: "t2", enabled: aiToolListEverything() } as never);
      expect(log().filter((line) => line === "invoke:p")).toHaveLength(hiddenInvokes);
      await plugged.runtime?.aclose?.();
      await kernel.dispose();
    }
  }, 60_000);
});
