import { afterEach, describe, expect, test } from "bun:test";

import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { GrantStatus, PluginCapability, PluginTrust, bootHarness } from "@agent-harness/kernel";
import type { GrantState, IBootConfig, IBrowserAutomationPort, IDictationPort, IDictationUtterance, IKernel } from "@agent-harness/kernel";
import { browserToolsPlugin } from "@agent-harness/plugin-browser-tools";
import * as browserTools from "@agent-harness/plugin-browser-tools/Tools";
import { computerToolsPlugin } from "@agent-harness/plugin-computer-tools";
import * as computerTools from "@agent-harness/plugin-computer-tools/Tools";
import { dictationPlugin } from "@agent-harness/plugin-dictation";
import * as dictation from "@agent-harness/plugin-dictation/Dictation";
import { computerUseDictationPlugin } from "@agent-harness/plugin-computer-use-dictation";
import * as bridge from "@agent-harness/plugin-computer-use-dictation/Bridge";
import { FakeComputerEngine, fakeComputerPort } from "../fixtures/computer-fake/Engine";

const BROWSER = "@agent-harness/plugin-browser-tools/Tools";
const COMPUTER = "@agent-harness/plugin-computer-tools/Tools";
const DICTATION = "@agent-harness/plugin-dictation/Dictation";
const BRIDGE = "@agent-harness/plugin-computer-use-dictation/Bridge";
const BROWSER_TURN_TOOLS = "plugin:browser-tools:browser";
const COMPUTER_TURN_TOOLS = "plugin:computer-tools:computer";

const ENTRIES = [
  [BROWSER, "browser-tools", browserTools, browserToolsPlugin, [PluginCapability.TurnTools, PluginCapability.BrowserAutomation]],
  [COMPUTER, "computer-tools", computerTools, computerToolsPlugin, [PluginCapability.TurnTools, PluginCapability.ComputerAutomation]],
  [DICTATION, "dictation", dictation, dictationPlugin, [PluginCapability.Dictation]],
  [BRIDGE, "computer-use-dictation", bridge, computerUseDictationPlugin, [PluginCapability.EventsPublish]],
] as const;

const kernels: IKernel[] = [];
const browserPort: IBrowserAutomationPort = { begin: () => ({ unavailable: true }), checkSecrets: () => undefined, redact: (text) => text };

function fakeDictation() {
  const listeners = new Set<(utterance: IDictationUtterance) => void>();
  const port: IDictationPort = {
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    isListening: () => false,
    stop: async () => undefined,
  };
  return { port, subscribers: () => listeners.size, emit: (utterance: IDictationUtterance) => { for (const one of [...listeners]) one(utterance); } };
}

async function boot(rows: IBootConfig["plugins"] = [], extra: Pick<IBootConfig, "grants" | "onCapabilityDenied"> = {}, ports: readonly (readonly [string, unknown])[] = []) {
  const kernel = await bootHarness({ plugins: [], modules: BUNDLED_MODULES, ...extra });
  kernels.push(kernel);
  const root = kernel.root as unknown as { provide(key: string, value: unknown): void };
  for (const [key, value] of ports) root.provide(key, value);
  if (rows.length > 0) await kernel.sync(rows);
  return kernel;
}

const granted = (bundleHash: string): GrantState => ({ status: GrantStatus.Granted, bundleHash, grantedBy: "wave8", grantedAt: 1, expiresAt: null, requestId: "wave8" });
const grantState = (status: typeof GrantStatus.Denied | typeof GrantStatus.Revoked | typeof GrantStatus.Expired, bundleHash: string): GrantState => ({ status, bundleHash, at: 1 });

afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

describe("the bundled Wave Eight public entries", () => {
  test.each(ENTRIES)("%s preserves module identity, root plugin, name and declared capabilities", (module, name, entry, rootPlugin, capabilities) => {
    const bundled = BUNDLED_MODULES[module] as typeof entry;
    expect(bundled).toBe(entry);
    expect(bundled.default).toBe(entry.default);
    expect(rootPlugin).toBe(entry.default);
    expect(bundled.default?.name).toBe(name);
    expect(bundled.default?.capabilities).toEqual([...capabilities]);
  });
});

describe("real contribution grants", () => {
  for (const [id, module, turnToolsId] of [
    ["browser-tools", BROWSER, BROWSER_TURN_TOOLS],
    ["computer-tools", COMPUTER, COMPUTER_TURN_TOOLS],
  ] as const) {
    test.each(["missing", GrantStatus.Denied, GrantStatus.Revoked, GrantStatus.Expired, GrantStatus.Granted] as const)(
      `${id}: %s grant of turn_tools controls mount and registration`,
      async (status) => {
        const denied: string[] = [];
        const kernel = await boot([{ id, module }], {
          grants: {
            trust: () => PluginTrust.User,
            get: (_pluginId, bundleHash, requested): GrantState | null => {
              if (requested !== PluginCapability.TurnTools) return granted(bundleHash);
              if (status === "missing") return null;
              return status === GrantStatus.Granted ? granted(bundleHash) : grantState(status, bundleHash);
            },
          },
          onCapabilityDenied: (pluginId, requested) => denied.push(`${pluginId}:${requested}`),
        });
        const active = status === GrantStatus.Granted;
        expect(kernel.snapshot().plugins.find((row) => row.id === id)).toMatchObject({
          trust: PluginTrust.User,
          status: active ? "active" : "failed",
        });
        expect(denied).toEqual(active ? [] : [`${id}:${PluginCapability.TurnTools}`]);
        expect(kernel.root.turnTools.ids()).toEqual(active ? [turnToolsId] : []);
        if (id === "computer-tools") expect(kernel.root.get("computerUse") !== undefined).toBe(active);
      },
    );
  }
});

describe("bundled device plugins mount, clean up and remount", () => {
  test("browser-tools registers its turn tool with the fake port and removes it on unmount", async () => {
    const kernel = await boot([], {}, [["browserAutomation", browserPort]]);
    const row = { id: "browser-tools", module: BROWSER };
    await kernel.sync([row]);
    expect(kernel.snapshot().plugins.find((plugin) => plugin.id === row.id)).toMatchObject({ status: "active", trust: PluginTrust.Bundled });
    expect(kernel.root.turnTools.ids()).toEqual([BROWSER_TURN_TOOLS]);
    const first = kernel.root.turnTools.require(BROWSER_TURN_TOOLS);
    await kernel.unmount(row.id);
    expect(kernel.root.turnTools.ids()).toEqual([]);
    await kernel.mount(row);
    expect(kernel.root.turnTools.ids()).toEqual([BROWSER_TURN_TOOLS]);
    expect(kernel.root.turnTools.require(BROWSER_TURN_TOOLS)).not.toBe(first);
    await kernel.dispose();
    await kernel.dispose();
    expect(kernel.root.get("turnTools")).toBeUndefined();
  });

  test("computer-tools owns computerUse beside its turn tool and removes both on unmount", async () => {
    const kernel = await boot([], {}, [["computerAutomation", fakeComputerPort(new FakeComputerEngine())]]);
    const row = { id: "computer-tools", module: COMPUTER };
    await kernel.sync([row]);
    expect(kernel.snapshot().plugins.find((plugin) => plugin.id === row.id)).toMatchObject({ status: "active", trust: PluginTrust.Bundled });
    expect(kernel.root.turnTools.ids()).toEqual([COMPUTER_TURN_TOOLS]);
    const use = kernel.root.computerUse;
    expect(use.isActive()).toBe(false);
    expect(use.activeSessions()).toEqual([]);
    await kernel.unmount(row.id);
    expect(kernel.root.get("computerUse")).toBeUndefined();
    expect(kernel.root.turnTools.ids()).toEqual([]);
    await kernel.mount(row);
    expect(kernel.root.computerUse).not.toBe(use);
    expect(kernel.root.computerUse.isActive()).toBe(false);
    await kernel.dispose();
    await kernel.dispose();
    expect(kernel.root.get("computerUse")).toBeUndefined();
  });

  test("dictation binds the fake port and drops its subscription on unmount and dispose", async () => {
    const fake = fakeDictation();
    const kernel = await boot([], {}, [["dictationPort", fake.port]]);
    const row = { id: "dictation", module: DICTATION };
    await kernel.sync([row]);
    expect(kernel.snapshot().plugins.find((plugin) => plugin.id === row.id)).toMatchObject({ status: "active", trust: PluginTrust.Bundled });
    const service = kernel.root.get("dictation");
    expect(service).toBeDefined();
    expect(fake.subscribers()).toBe(1);
    await kernel.unmount(row.id);
    expect(kernel.root.get("dictation")).toBeUndefined();
    expect(fake.subscribers()).toBe(0);
    await kernel.mount(row);
    expect(kernel.root.get("dictation")).not.toBe(service);
    expect(fake.subscribers()).toBe(1);
    await kernel.dispose();
    await kernel.dispose();
    expect(fake.subscribers()).toBe(0);
  });

  test("computer-use-dictation routes spoken phrases only while mounted, then unsubscribes", async () => {
    const fake = fakeDictation();
    const seen: string[] = [];
    const kernel = await boot([], {}, [
      ["dictationPort", fake.port],
      ["computerAutomation", fakeComputerPort(new FakeComputerEngine())],
    ]);
    await kernel.sync([
      { id: "dictation", module: DICTATION },
      { id: "computer-tools", module: COMPUTER },
      { id: "computer-use-dictation", module: BRIDGE, options: { onUtterance: (utterance: IDictationUtterance) => { seen.push(utterance.text); } } },
    ]);
    expect(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.status])).toEqual([
      ["dictation", "active"],
      ["computer-tools", "active"],
      ["computer-use-dictation", "active"],
    ]);
    const signal = AbortSignal.timeout(5_000);
    const built = await kernel.root.turnTools.require(COMPUTER_TURN_TOOLS).factory(
      { id: "wave8-session" },
      { sessionId: "wave8-session", turnId: "t1", signal, log: () => undefined },
      signal,
    );
    expect(built).toBeDefined();
    expect(kernel.root.computerUse.isActive()).toBe(true);
    fake.emit({ kind: "phrase", text: "click save", sessionId: "d1", run: 1 });
    expect(seen).toEqual(["click save"]);
    await kernel.unmount("computer-use-dictation");
    fake.emit({ kind: "phrase", text: "ignored", sessionId: "d1", run: 1 });
    expect(seen).toEqual(["click save"]);
    await built?.cleanup?.();
    expect(kernel.root.computerUse.isActive()).toBe(false);
  });
});
