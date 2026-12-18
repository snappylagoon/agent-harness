import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventType, PluginAuditKind } from "@agent-harness/event-bus";
import { KillStage } from "@agent-harness/kernel";
import { readSafeModeFlag } from "@agent-harness/host/methods/PluginKill";

import { cleanup, startServer } from "../api/Support";
import type { Running } from "../api/Support";

// The host side of kill, global kill and safe mode (docs/PLUGIN_CAPABILITIES.md, "Safe mode, kill switch, audit").

let base: string;
let overrides: string;
let running: Running;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "plugkill-"));
  overrides = join(base, "plugin-overrides.json");
  running = await startServer({ pluginOverrides: overrides });
});
afterAll(async () => {
  await cleanup();
  rmSync(base, { recursive: true, force: true });
});

const audits = async () => {
  await running.host.pluginAudit.flush();
  return (await (await running.host.bus()).read(["**"], 0, 500)).events.filter((event) => event.type === EventType.PluginAudit).map((event) => event.data as Record<string, unknown>);
};

describe("killPlugin", () => {
  test("runs the registered stages in kill order, keeps the plugin off, and records a Kill fact", async () => {
    const seen: string[] = [];
    for (const stage of [KillStage.Services, KillStage.TurnTools, KillStage.Hooks]) {
      running.host.kernel.registerKillStage(stage, (id) => void seen.push(`${stage}:${id}`));
    }
    const result = await running.host.killPlugin("fake", "ann");
    expect(seen).toEqual([`${KillStage.Hooks}:fake`, `${KillStage.TurnTools}:fake`, `${KillStage.Services}:fake`]);
    expect(result).toMatchObject({ id: "fake", persisted: true });
    expect(JSON.parse(readFileSync(overrides, "utf8")).plugins.fake).toEqual({ enabled: false });
    expect(await audits()).toContainEqual(expect.objectContaining({ kind: PluginAuditKind.Kill, plugin: "fake", actor: "ann" }));
  });

  test("an unknown plugin is refused as invalid input", async () => {
    await expect(running.host.killPlugin("none", "ann")).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("global kill and safe mode", () => {
  test("the global kill flag is set on the kernel and recorded", async () => {
    await running.host.setGlobalKill(true, "ann");
    expect(running.host.kernel.globalKill()).toBe(true);
    await running.host.setGlobalKill(false, "ann");
    expect(running.host.kernel.globalKill()).toBe(false);
    expect((await audits()).filter((fact) => fact.kind === PluginAuditKind.Kill && fact.plugin === "").length).toBe(2);
  });

  test("safe mode is kept for the next boot, takes effect on restart, and is recorded", async () => {
    expect(running.host.setSafeMode(true, "ann")).toEqual({ enabled: true, takesEffect: "restart", persisted: true });
    expect(readSafeModeFlag(overrides)).toBe(true);
    expect(running.host.kernel.safeMode()).toBe(false);
    running.host.setSafeMode(false, "ann");
    expect(readSafeModeFlag(overrides)).toBe(false);
    expect((await audits()).filter((fact) => fact.kind === PluginAuditKind.SafeMode).length).toBe(2);
  });

  test("a host booted in safe mode mounts bundled plugins only", async () => {
    const safe = await startServer({ safeMode: true });
    expect(safe.host.kernel.safeMode()).toBe(true);
    const rows = safe.host.listPlugins().items;
    expect(rows.filter((row) => row.status === "mounted").every((row) => row.trust === "bundled")).toBe(true);
  });
});
