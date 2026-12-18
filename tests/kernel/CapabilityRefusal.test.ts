import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import {
  GrantStatus,
  PluginCapability,
  PluginTrust,
  bootHarness,
  definePlugin,
  effectiveSetOf,
  guardCtx,
} from "@agent-harness/kernel";
import type { GrantState, IGrantSource, PluginCapabilityName } from "@agent-harness/kernel";

// The refusal table of docs/PLUGIN_CAPABILITIES.md: trust tier by capability by grant state, through `effectiveSetOf` and `guardCtx`,
// and one boot of a path row (default closed, then an operator allow).

const granted: GrantState = { status: GrantStatus.Granted, grantedBy: "owner", grantedAt: 1, expiresAt: null, bundleHash: "h", requestId: "r" };
const grantsOf = (wires: readonly string[]): IGrantSource => ({ get: (_id, _hash, wire) => (wires.includes(wire) ? granted : null) });

const Tools = PluginCapability.ContributeTools;
const Network = PluginCapability.Network;
const ReplacePrompt = PluginCapability.ReplacePrompt;

type Case = { trust: PluginTrust; wire: string; name: PluginCapabilityName; state: "granted" | "ungranted" | "operator"; open: boolean };
const cases: Case[] = [
  { trust: PluginTrust.Bundled, wire: Tools, name: Tools, state: "ungranted", open: true },
  { trust: PluginTrust.User, wire: Tools, name: Tools, state: "ungranted", open: false },
  { trust: PluginTrust.User, wire: Tools, name: Tools, state: "granted", open: true },
  { trust: PluginTrust.User, wire: Tools, name: Tools, state: "operator", open: true },
  { trust: PluginTrust.User, wire: `${PluginCapability.Fs}:/work:read`, name: PluginCapability.Fs, state: "granted", open: true },
  { trust: PluginTrust.Marketplace, wire: Tools, name: Tools, state: "granted", open: true },
  { trust: PluginTrust.Marketplace, wire: `${Network}:example.com`, name: Network, state: "granted", open: false },
  { trust: PluginTrust.Marketplace, wire: `${Network}:example.com`, name: Network, state: "operator", open: false },
  { trust: PluginTrust.SelfEdited, wire: `${Network}:example.com`, name: Network, state: "granted", open: false },
  { trust: PluginTrust.SelfEdited, wire: ReplacePrompt, name: ReplacePrompt, state: "granted", open: false },
  { trust: PluginTrust.SelfEdited, wire: ReplacePrompt, name: ReplacePrompt, state: "operator", open: false },
];

describe("effective set by trust, capability and grant state", () => {
  for (const { trust, wire, name, state, open } of cases) {
    test(`${trust} ${wire} ${state} is ${open ? "open" : "closed"}`, () => {
      const set = effectiveSetOf({
        pluginId: "p",
        plugin: { capabilities: [wire] },
        trust,
        ...(state === "granted" ? { grants: grantsOf([wire]) } : {}),
        ...(state === "operator" ? { operatorAllow: [wire] } : {}),
      });
      expect(set.includes(name)).toBe(open);
    });
  }

  test("an operator entry is a ceiling: a granted capability outside it is closed", () => {
    const set = effectiveSetOf({
      pluginId: "p",
      plugin: { capabilities: [Tools, PluginCapability.ContributeSkills] },
      trust: PluginTrust.User,
      grants: grantsOf([Tools, PluginCapability.ContributeSkills]),
      operatorAllow: [Tools],
    });
    expect(set).toEqual([Tools]);
  });

  test("the data declaration is folded in: a collection is the capability data", () => {
    const plugin = { data: { collections: ["notes"], vectors: true } };
    const set = effectiveSetOf({ pluginId: "p", plugin, trust: PluginTrust.User, grants: grantsOf(["data:notes", PluginCapability.Vectors]) });
    expect(set).toEqual([PluginCapability.Data, PluginCapability.Vectors]);
  });

  test("a bundled plugin with no capabilities field may contribute (the choice for plugins that declare nothing yet)", () => {
    const set = effectiveSetOf({ pluginId: "p", plugin: {}, trust: PluginTrust.Bundled });
    expect(set).toContain(Tools);
    expect(set).not.toContain(Network);
  });
});

describe("definePlugin", () => {
  test("an invalid capability string throws", () => {
    expect(() => definePlugin({ name: "x", capabilities: ["no_such"], apply() {} })).toThrow(/invalid capability/);
  });
});

describe("guardCtx", () => {
  const fake = () => {
    const registered: string[] = [];
    return { registered, ctx: { tools: { register: (id: string) => registered.push(id), has: () => true }, other: 1 } as never };
  };

  test("an undeclared use throws capability_denied and calls onDenied", () => {
    const { ctx, registered } = fake();
    const told: string[] = [];
    const view = guardCtx(ctx, { pluginId: "p", effective: [], onDenied: (plugin, capability) => told.push(`${plugin}:${capability}`) }) as unknown as {
      tools: { register(id: string): unknown };
    };
    let thrown: unknown;
    try {
      view.tools.register("t");
    } catch (error) {
      thrown = error;
    }
    expect((thrown as { code?: string }).code).toBe(AiErrorCode.CapabilityDenied);
    expect(told).toEqual([`p:${Tools}`]);
    expect(registered).toEqual([]);
  });

  test("a granted use passes through, and other members are untouched", () => {
    const { ctx, registered } = fake();
    const view = guardCtx(ctx, { pluginId: "p", effective: [Tools] }) as unknown as { tools: { register(id: string): unknown; has(): boolean }; other: number };
    view.tools.register("t");
    expect(registered).toEqual(["t"]);
    expect(view.tools.has()).toBe(true);
    expect(view.other).toBe(1);
  });
});

describe("a path row in a booted kernel", () => {
  const project = mkdtempSync(join(tmpdir(), "kernel-capability-"));
  afterAll(() => rmSync(project, { recursive: true, force: true }));
  const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
  const rows = [{ id: "p", module: "./fixtures/CapTool.ts" }];

  test("default closed: no grant source, the registration is refused and the plugin fails", async () => {
    const denied: string[] = [];
    const kernel = await bootHarness({ plugins: rows, baseUrl, reload: { cacheDir: project }, onCapabilityDenied: (plugin, capability) => denied.push(`${plugin}:${capability}`) });
    const snapshot = kernel.snapshot();
    expect(snapshot.plugins[0]).toMatchObject({ trust: PluginTrust.User, capabilities: [Tools] });
    expect(snapshot.registries.tools).toEqual([]);
    expect(denied).toEqual([`p:${Tools}`]);
    await kernel.dispose();
  }, 60_000);

  test("the operator allow list pre-approves it", async () => {
    const kernel = await bootHarness({ plugins: rows, baseUrl, reload: { cacheDir: project }, allow: { p: [Tools] } });
    expect(kernel.snapshot().registries.tools).toEqual([{ id: "cap-tool", owner: "p" }]);
    await kernel.dispose();
  }, 60_000);
});
