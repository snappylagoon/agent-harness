import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import type { IRegistryChange } from "@agent-harness/kernel";

// registerHook: the id is `plugin:<row>:<id>`, `builtin` is dropped, a gate fails closed, the timeout is capped, a grant is needed.

const project = mkdtempSync(join(tmpdir(), "kernel-hooks-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const refusals = ((globalThis as Record<string, unknown>)["hookRefusals"] ??= {}) as Record<string, string[]>;
const rows = (...ids: string[]) => ids.map((id) => ({ id, module: "./fixtures/HookPlugin.ts" }));
const boot = (ids: string[], allow?: Record<string, string[]>) =>
  bootHarness({ plugins: rows(...ids), baseUrl, reload: { cacheDir: project }, ...(allow === undefined ? {} : { allow }) });

const Observe = PluginCapability.HooksObserve;
const Gate = PluginCapability.HooksGate;

describe("registerHook", () => {
  test("the id prefix is forced, builtin is dropped, a gate is closed and the timeout is capped", async () => {
    const kernel = await boot(["p"], { p: [Observe, Gate] });
    const list = kernel.root.hooks.list();
    expect(list.map((row) => row.id)).toEqual(["plugin:p:watch", "plugin:p:guard"]);
    for (const { entry } of list) {
      expect(entry).not.toHaveProperty("builtin");
      expect(entry.timeoutMs).toBe(5000);
    }
    expect(list.map((row) => row.entry.failure)).toEqual(["open", "closed"]);
    expect(list.map((row) => row.owner)).toEqual(["p", "p"]);
    await kernel.dispose();
  }, 60_000);

  test("two plugins with one local id get distinct ids, in install order", async () => {
    const kernel = await boot(["a", "b"], { a: [Observe, Gate], b: [Observe, Gate] });
    expect(kernel.root.hooks.ids()).toEqual(["plugin:a:watch", "plugin:a:guard", "plugin:b:watch", "plugin:b:guard"]);
    await kernel.dispose();
  }, 60_000);

  test("an unmount removes the entries", async () => {
    const kernel = await boot(["p"], { p: [Observe, Gate] });
    const changes: string[] = [];
    kernel.root.on("registry/changed", (change: IRegistryChange) => void (change.registry === "hooks" && changes.push(`${change.kind}:${change.id}`)));
    await kernel.unmount("p");
    expect(kernel.root.hooks.ids()).toEqual([]);
    expect(changes.sort()).toEqual(["removed:plugin:p:guard", "removed:plugin:p:watch"]);
    await kernel.dispose();
  }, 60_000);

  const refused: { name: string; allow: Record<string, string[]> | undefined; row: string; registered: string[]; codes: string[] }[] = [
    { name: "no grant: nothing registers, capability_denied", allow: undefined, row: "n1", registered: [], codes: [AiErrorCode.CapabilityDenied, AiErrorCode.CapabilityDenied] },
    { name: "observe only: the gate is refused", allow: { n2: [Observe] }, row: "n2", registered: ["plugin:n2:watch"], codes: [AiErrorCode.CapabilityDenied] },
  ];
  for (const { name, allow, row, registered, codes } of refused) {
    test(name, async () => {
      const kernel = await boot([row], allow);
      expect(kernel.root.hooks.ids()).toEqual(registered);
      expect(refusals[row]).toEqual(codes);
      await kernel.dispose();
    }, 60_000);
  }
});
