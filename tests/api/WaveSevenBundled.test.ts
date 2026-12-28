import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { IAiToolRuntime } from "@agent-harness/agent";
import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { PluginDataApi } from "@agent-harness/core";
import { GrantStatus, PluginTrust, bootHarness } from "@agent-harness/kernel";
import type { GrantState, IBootConfig, IKernel } from "@agent-harness/kernel";
import { AiErrorCode, PluginCapability } from "@agent-harness/plugin-sdk";
import { dataOf, type PluginCollection, type PluginScope } from "@agent-harness/plugin-data";
import { waitFor } from "../e2e/support/Process";
import { PROBE_CAPABILITIES, SAMPLE_CAPABILITIES, SampleIds, SamplePlugin } from "@agent-harness/plugin-capability-sample";
import * as sample from "@agent-harness/plugin-capability-sample/Sample";
import * as probe from "@agent-harness/plugin-capability-sample/Probe";
import { CODE_REVIEW_PLUGIN, FileStatus, ItemState, REVIEW_TOOL, ReviewCollection, ReviewState } from "@agent-harness/plugin-code-review";
import * as review from "@agent-harness/plugin-code-review/CodeReview";
import { NOTES_COLLECTION, NOTES_PLUGIN } from "@agent-harness/plugin-notes-data";
import * as notes from "@agent-harness/plugin-notes-data/Notes";

const SAMPLE = "@agent-harness/plugin-capability-sample/Sample";
const PROBE = "@agent-harness/plugin-capability-sample/Probe";
const NOTES = "@agent-harness/plugin-notes-data/Notes";
const REVIEW = "@agent-harness/plugin-code-review/CodeReview";
const DATA = "@agent-harness/plugin-data/Data";
const STORAGE = "@agent-harness/plugin-storage/Storage";
const ENTRIES = [
  [SAMPLE, SamplePlugin.Name, sample, SAMPLE_CAPABILITIES],
  [PROBE, SamplePlugin.ProbeName, probe, PROBE_CAPABILITIES],
  [NOTES, NOTES_PLUGIN, notes, []],
  [REVIEW, CODE_REVIEW_PLUGIN, review, [PluginCapability.ContributeTools]],
] as const;
const kernels: IKernel[] = [];
const folders: string[] = [];
const storageRow = () => ({ id: "storage", module: STORAGE, options: { url: "libsql::memory:" } });
const dataRow = () => ({ id: "data", module: DATA, options: { gcIntervalSeconds: 0 } });
const reviewRow = () => ({ id: CODE_REVIEW_PLUGIN, module: REVIEW, options: { prefix: "wave7_" } });
const REVIEW_ID = `wave7_${REVIEW_TOOL}`;
const user: PluginScope = { kind: "user", id: "wave7-user" };
const project: PluginScope = { kind: "project", id: "wave7-project" };
const call = () => ({ signal: AbortSignal.timeout(5_000) });

async function boot(plugins: IBootConfig["plugins"], extra: Pick<IBootConfig, "grants" | "onCapabilityDenied"> = {}) {
  const cacheDir = mkdtempSync(join(tmpdir(), "wave7-bundled-"));
  folders.push(cacheDir);
  // Use the host's actual bindings, including its SDK data accessor bootstrap.
  const kernel = await bootHarness({ plugins, modules: BUNDLED_MODULES, reload: { cacheDir }, ...extra });
  kernels.push(kernel);
  return kernel;
}
function pluginOf(kernel: IKernel, id: string) {
  const plugin = kernel.snapshot().plugins.find(row => row.id === id);
  if (plugin === undefined) throw new Error(`${id} did not mount`);
  return plugin;
}
function collectionOf(kernel: IKernel, plugin: string, collection: string): PluginCollection {
  const found = dataOf(kernel.root).find(plugin, collection);
  if (found === undefined) throw new Error(`${plugin}/${collection} was not declared`);
  return found;
}
async function reviewCall(kernel: IKernel, input: Record<string, unknown>, projectId = project.id) {
  const output = await kernel.root.tools.require(REVIEW_ID).handler({ ...input, project_id: projectId }, call());
  expect(typeof output).toBe("string");
  return JSON.parse(output as string);
}

afterEach(async () => {
  try {
    for (const kernel of kernels.splice(0)) await kernel.dispose();
  } finally {
    delete (globalThis as Record<string, unknown>)[probe.PROBE_RESULT_KEY];
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  }
});

describe("the bundled Wave Seven public entries", () => {
  test.each(ENTRIES)("%s preserves runtime identity and declared capabilities", (module, name, entry, capabilities) => {
    const bundled = BUNDLED_MODULES[module] as typeof entry;
    expect(bundled.default).toBe(entry.default);
    expect(bundled.default.name).toBe(name);
    expect(bundled.default.capabilities).toEqual([...capabilities]);
  });
});

describe("real contribution grants", () => {
  for (const [module, id, capability] of [
    [SAMPLE, SamplePlugin.Name, PluginCapability.HooksGate],
    [SAMPLE, SamplePlugin.Name, PluginCapability.TurnTools],
    [PROBE, SamplePlugin.ProbeName, PluginCapability.HooksObserve],
    [REVIEW, CODE_REVIEW_PLUGIN, PluginCapability.ContributeTools],
  ] as const) {
    test.each(["missing", GrantStatus.Denied, GrantStatus.Revoked, GrantStatus.Expired, GrantStatus.Granted] as const)(
      `${id} ${capability}: %s grant`, async status => {
        const denied: string[] = [];
        const kernel = await boot([storageRow(), dataRow(), { id, module }], {
          grants: {
            trust: () => PluginTrust.User,
            get: (_id, bundleHash, requested): GrantState | null => {
              const chosen = requested === capability ? status : GrantStatus.Granted;
              if (chosen === "missing") return null;
              return chosen === GrantStatus.Granted
                ? { status: chosen, bundleHash, grantedBy: "wave7", grantedAt: 1, expiresAt: null, requestId: "wave7" }
                : { status: chosen, bundleHash, at: 1 };
            },
          },
          onCapabilityDenied: (owner, requested) => denied.push(`${owner}:${requested}`),
        });
        const granted = status === GrantStatus.Granted;
        expect(pluginOf(kernel, id).trust).toBe(PluginTrust.User);
        // Probe catches refusals and stays active; Sample/Review fail apply.
        expect(pluginOf(kernel, id).status).toBe(granted || module === PROBE ? "active" : "failed");
        if (module === PROBE) {
          // Observer registration falls back to the gate permission. Probe also tries a gate separately.
          expect(denied.filter(key => key === `${id}:${PluginCapability.HooksGate}`)).toHaveLength(granted ? 1 : 2);
        } else {
          expect(denied.includes(`${id}:${capability}`)).toBe(!granted);
        }
        if (module === PROBE) {
          expect(probe.probe.result?.observe).toBe(granted ? probe.PROBE_ALLOWED : AiErrorCode.CapabilityDenied);
          expect(kernel.root.hooks.ids()).toHaveLength(granted ? 1 : 0);
        } else if (module === SAMPLE) {
          expect(kernel.root.turnTools.ids()).toHaveLength(granted ? 1 : 0);
          expect(kernel.root.hooks.ids()).toHaveLength(granted ? 1 : 0);
        } else {
          expect(kernel.root.tools.ids()).toEqual(granted ? [REVIEW_TOOL] : []);
        }
      },
    );
  }

  test("Probe permits its observer, refuses undeclared registrations and cleans up on unmount", async () => {
    const row = { id: SamplePlugin.ProbeName, module: PROBE };
    const denied: string[] = [];
    const kernel = await boot([row], { onCapabilityDenied: (_id, capability) => denied.push(capability) });
    expect(probe.probe.result).toMatchObject({
      observe: probe.PROBE_ALLOWED,
      turnTools: AiErrorCode.CapabilityDenied,
      gate: AiErrorCode.CapabilityDenied,
    });
    expect(denied.sort()).toEqual([PluginCapability.HooksGate, PluginCapability.TurnTools].sort());
    expect(kernel.root.hooks.list().map(row => [row.owner, row.entry.kind])).toEqual([[row.id, "observe"]]);
    expect(kernel.root.turnTools.ids()).toEqual([]);
    await kernel.unmount(row.id);
    expect(kernel.root.hooks.ids()).toEqual([]);
    await kernel.mount(row);
    expect(kernel.root.hooks.ids()).toHaveLength(1);
  });
});

describe("Sample through actual turn and data bindings", () => {
  test("stores session notes, refuses invalid input, and restores rows after remount", async () => {
    const row = { id: SamplePlugin.Name, module: SAMPLE };
    const kernel = await boot([storageRow(), dataRow(), row]);
    expect(pluginOf(kernel, row.id)).toMatchObject({ status: "active", trust: PluginTrust.Bundled });
    const registration = kernel.root.turnTools.require(`plugin:${row.id}:${SampleIds.TurnTools}`);
    const signal = AbortSignal.timeout(5_000);
    const offered = await registration.factory({ id: "wave7-session" }, { sessionId: "wave7-session", signal, log: () => {} }, signal);
    expect(offered).toBeDefined();
    const runtime = offered!.tools as IAiToolRuntime;
    expect((await runtime.tools(aiToolListEverything())).map(row => [row.tool.name, row.access])).toEqual([[SampleIds.Tool, "write"]]);
    const invoke = (text: string) => runtime.invoke(AiToolInvocationSchema.parse({
      callId: "wave7", tool: SampleIds.Tool, input: { text }, enabled: aiToolListEverything(), signal,
    }));
    const result = await invoke("offline note");
    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") throw new Error("sample tool did not complete");
    const stored = JSON.parse(result.output);
    expect(stored.ok).toBe(true);
    const collection = collectionOf(kernel, row.id, SampleIds.Collection);
    const session: PluginScope = { kind: "session", id: "wave7-session" };
    expect((await collection.get(stored.id, [session]))?.data).toEqual({ text: "offline note", scrubbed: false });
    expect(await collection.get(stored.id, [{ kind: "session", id: "other" }])).toBeNull();
    const invalid = await invoke(" ");
    expect(invalid.kind).toBe("completed");
    if (invalid.kind === "completed") expect(JSON.parse(invalid.output).ok).toBe(false);
    expect(await collection.count([session])).toBe(1);
    await kernel.unmount(row.id);
    expect(kernel.root.turnTools.ids()).toEqual([]);
    expect(kernel.root.hooks.ids()).toEqual([]);
    await kernel.mount(row);
    expect((await collectionOf(kernel, row.id, SampleIds.Collection).get(stored.id, [session]))?.data.text).toBe("offline note");
    expect(kernel.root.turnTools.ids()).toHaveLength(1);
    expect(kernel.root.hooks.ids()).toHaveLength(1);
  });
});

describe("Notes and Code Review with real storage", () => {
  // pending --Data mount--> active --plugin/Data unmount--> absent
  // --Data/plugin remount--> active with rows still in the storage service.
  test("Notes waits for Data, validates scope/schema and survives Data replacement without grants", async () => {
    const row = { id: NOTES_PLUGIN, module: NOTES, options: { model: "wave7-offline", dimension: 3 } };
    const denied: string[] = [];
    const kernel = await boot([storageRow(), row], {
      grants: { trust: () => PluginTrust.User, get: () => null },
      onCapabilityDenied: (id, capability) => denied.push(`${id}:${capability}`),
    });
    expect(pluginOf(kernel, row.id).status).toBe("pending");
    await kernel.mount(dataRow());
    await waitFor(() => pluginOf(kernel, row.id).status === "active", 3000, "Notes activation", 10);
    const collection = collectionOf(kernel, row.id, NOTES_COLLECTION);
    expect(collection.manifest.vector).toMatchObject({ model: "wave7-offline", dimension: 3 });
    // Omit body: no embedding provider or background worker is needed.
    await collection.create({ title: "persisted offline" }, { scope: user, id: "note-one" });
    await expect(collection.create({ title: 7 }, { scope: user })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
    await expect(collection.create({ title: "bad scope" }, { scope: { kind: "session", id: "s" } })).rejects.toThrow();
    expect(await collection.get("note-one", [project])).toBeNull();
    expect(await collection.count([user])).toBe(1);
    expect(dataOf(kernel.root).apiLevel(row.id, NOTES_COLLECTION)).toBe(PluginDataApi.None);
    await kernel.unmount(row.id);
    await kernel.unmount("data");
    expect(kernel.root.get("data")).toBeUndefined();
    await kernel.mount(dataRow());
    await kernel.mount(row);
    expect((await collectionOf(kernel, row.id, NOTES_COLLECTION).get("note-one", [user]))?.data).toEqual({ title: "persisted offline" });
    expect(denied).toEqual([]);
  });

  test("Code Review persists its table ledger, isolates projects and removes its tool on unmount", async () => {
    const row = reviewRow();
    const kernel = await boot([storageRow(), dataRow(), row]);
    expect(kernel.root.tools.list().map(row => [row.id, row.owner, row.entry.access])).toEqual([[REVIEW_ID, CODE_REVIEW_PLUGIN, "write"]]);
    for (const name of Object.values(ReviewCollection)) expect(collectionOf(kernel, row.id, name)).toBeDefined();
    const started = await reviewCall(kernel, { op: "start", title: "Offline review", base: "base", head: "head", files: [
      { path: "example.ts", status: FileStatus.Modified, diff: "@@ -1 +1 @@\n-const x = 1;\n+const x = 2;\n" },
    ] });
    expect(started).toMatchObject({ state: ReviewState.Running, selected: 1, excluded: [] });
    const read = { op: "read", review_id: started.review_id };
    expect(await reviewCall(kernel, read)).toMatchObject({
      review: { id: started.review_id, title: "Offline review", final: false },
      items: [{ path: "example.ts", state: ItemState.Selected }], findings: [],
    });
    expect(await reviewCall(kernel, read, "other-project")).toMatchObject({ error: expect.stringContaining("no review") });
    await kernel.unmount(row.id);
    expect(kernel.root.tools.ids()).toEqual([]);
    await kernel.unmount("data");
    await kernel.mount(dataRow());
    await kernel.mount(row);
    expect(await reviewCall(kernel, read)).toMatchObject({ review: { id: started.review_id, state: ReviewState.Running } });
    await reviewCall(kernel, { op: "cancel", review_id: started.review_id });
    expect(await reviewCall(kernel, read)).toMatchObject({ review: { state: ReviewState.Cancelled, final: true } });
    await kernel.dispose();
    await kernel.dispose();
    expect(kernel.root.get("tools")).toBeUndefined();
    expect(kernel.root.get("data")).toBeUndefined();
    expect(kernel.root.get("storage")).toBeUndefined();
  });
});
