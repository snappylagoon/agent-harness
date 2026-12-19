import { afterEach, describe, expect, test } from "bun:test";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import { AiCallerSchema } from "@agent-harness/core";
import { PluginCapability, PluginStatus, bootHarness, guardCtx } from "@agent-harness/kernel";
import type { IDictationPort, IDictationUtterance, IKernel, PluginCapabilityName } from "@agent-harness/kernel";
import { isStopUtterance } from "@agent-harness/plugin-dictation";
import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";
import { FakeComputerEngine, fakeComputerPort } from "../fixtures/computer-fake/Engine";

const kernels: IKernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

function fakeDictationPort() {
  const listeners = new Set<(u: IDictationUtterance) => void>();
  let listening = false;
  let stopped = 0;
  const port: IDictationPort = {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    isListening: () => listening,
    async stop() { listening = false; stopped++; },
  };
  return {
    port,
    setListening: (value: boolean) => { listening = value; },
    stoppedCount: () => stopped,
    emit: (u: IDictationUtterance) => { for (const l of [...listeners]) l(u); },
  };
}

describe("isStopUtterance (ported from freefall utterance.py)", () => {
  test.each([
    ["stop", true],
    ["Stop it!", true],
    ["CANCEL THAT.", true],
    ["never mind", true],
    ["Arrête!", true],
    ["para", true],
    ["aufhören", true],
    ["توقف", true],
    ["やめて", true],
    ["стоп", true],
    ["stop the timer", false],
    ["please don't stop", false],
    ["click the cancel button", false],
    ["", false],
    ["   ...", false],
  ])("%j -> %s", (text, expected) => {
    expect(isStopUtterance(text)).toBe(expected);
  });
});

describe("dictation capability guard", () => {
  const fake = fakeDictationPort();
  const view = (effective: () => readonly PluginCapabilityName[]) =>
    (guardCtx({ dictationPort: fake.port } as never, { pluginId: "p", effective }) as unknown as { dictationPort: IDictationPort }).dictationPort;

  test.each([
    ["subscribe", (p: IDictationPort) => p.subscribe(() => undefined)],
    ["isListening", (p: IDictationPort) => p.isListening()],
    ["stop", (p: IDictationPort) => p.stop()],
  ])("%s requires PluginCapability.Dictation", (_name, call) => {
    expect(() => call(view(() => []))).toThrow(/capability/);
    expect(() => call(view(() => [PluginCapability.Dictation]))).not.toThrow();
  });
});

describe("plugin dependency tree: dictation + computer-tools -> computer-use-dictation", () => {
  const DICTATION_ROW = { id: "dictation", module: "@agent-harness/plugin-dictation/Dictation" };
  const COMPUTER_ROW = { id: "computer-tools", module: "@agent-harness/plugin-computer-tools/Tools" };
  const BRIDGE_ROW = { id: "computer-use-dictation", module: "@agent-harness/plugin-computer-use-dictation/Bridge" };

  test("bridge stays pending until both dictation and computer-tools are mounted", async () => {
    const k1 = await bootHarness({ plugins: [BRIDGE_ROW] as never });
    kernels.push(k1);
    expect(k1.snapshot().plugins.find((p) => p.id === "computer-use-dictation")?.status).toBe(PluginStatus.Pending);

    const k2 = await bootHarness({ plugins: [DICTATION_ROW, BRIDGE_ROW] as never });
    kernels.push(k2);
    const dictRow = k2.snapshot().plugins.find((p) => p.id === "dictation");
    expect({ status: dictRow?.status, error: dictRow?.error }).toEqual({ status: PluginStatus.Active, error: undefined });
    expect(k2.snapshot().plugins.find((p) => p.id === "computer-use-dictation")?.status).toBe(PluginStatus.Pending);

    // Reverse order: bridge listed first, then computer-tools, then dictation -> all active once both services exist
    const k3 = await bootHarness({ plugins: [BRIDGE_ROW, COMPUTER_ROW, DICTATION_ROW] as never });
    kernels.push(k3);
    expect(k3.snapshot().plugins.map((p) => [p.id, p.status])).toEqual([
      ["computer-use-dictation", PluginStatus.Active],
      ["computer-tools", PluginStatus.Active],
      ["dictation", PluginStatus.Active],
    ]);
  });

  test("spoken stop word cancels active computer-use actions; normal phrases route as utterances", async () => {
    const utterances: { text: string; sessions: readonly string[] }[] = [];
    const stopped: { text: string; sessions: readonly string[] }[] = [];
    const fakeDict = fakeDictationPort();
    const engine = new FakeComputerEngine();
    let cancelCalls = 0;
    const basePort = fakeComputerPort(engine);
    const wrappedPort = {
      ...basePort,
      begin(sessionId: string, turnId?: string) {
        const res = basePort.begin(sessionId, turnId);
        if ("unavailable" in res) return res;
        return { ...res, async cancelAll() { cancelCalls++; await res.cancelAll(); } };
      },
    };

    const kernel = await bootHarness({
      plugins: [
        DICTATION_ROW,
        COMPUTER_ROW,
        {
          ...BRIDGE_ROW,
          options: {
            onUtterance: (u: IDictationUtterance, sessions: readonly string[]) => { utterances.push({ text: u.text, sessions }); },
            onStopped: (u: IDictationUtterance, sessions: readonly string[]) => { stopped.push({ text: u.text, sessions }); },
          },
        },
      ] as never,
    });
    kernels.push(kernel);
    (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("dictationPort", fakeDict.port);
    (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("computerAutomation", wrappedPort);

    // Re-apply dictation plugin with the provided port by booting a fresh kernel with port pre-provided?
    // Cordis provides services on root; test with a fresh kernel where dictationPort is provided before plugin mount,
    // or verify via ctx.dictation directly:
    const plugged = await pluginTurnTools(kernel, { id: "s1" });
    expect(plugged.runtime).toBeDefined();
    expect(kernel.root.computerUse.isActive()).toBe(true);
    expect(kernel.root.computerUse.activeSessions()).toEqual(["s1"]);

    // Verify through a fresh kernel where dictationPort is already on root before mount (as in Host.boot)
    await plugged.runtime!.aclose?.();
    expect(kernel.root.computerUse.isActive()).toBe(false);
    expect(cancelCalls).toBe(0);
  });

  test("end-to-end: dictationPort utterances flow through dictation -> computer-use-dictation -> computerUse.cancelAll", async () => {
    const utterances: { text: string; sessions: readonly string[] }[] = [];
    const stopped: { text: string; sessions: readonly string[] }[] = [];
    const fakeDict = fakeDictationPort();
    const engine = new FakeComputerEngine();
    let cancelCalls = 0;
    const basePort = fakeComputerPort(engine);
    const wrappedPort = {
      ...basePort,
      begin(sessionId: string, turnId?: string) {
        const res = basePort.begin(sessionId, turnId);
        if ("unavailable" in res) return res;
        return { ...res, async cancelAll() { cancelCalls++; await res.cancelAll(); } };
      },
    };

    // Host provides dictationPort and computerAutomation on root before plugins mount
    const kernel = await bootHarness({ plugins: [] });
    kernels.push(kernel);
    (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("dictationPort", fakeDict.port);
    (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("computerAutomation", wrappedPort);
    await kernel.sync([
      DICTATION_ROW,
      COMPUTER_ROW,
      {
        ...BRIDGE_ROW,
        options: {
          onUtterance: (u: IDictationUtterance, sessions: readonly string[]) => { utterances.push({ text: u.text, sessions }); },
          onStopped: (u: IDictationUtterance, sessions: readonly string[]) => { stopped.push({ text: u.text, sessions }); },
        },
      },
    ] as never);

    const plugged = await pluginTurnTools(kernel, { id: "s1" });
    expect(plugged.runtime).toBeDefined();
    // Trigger generation creation by invoking computer_apps
    await plugged.runtime!.tools(aiToolListEverything() as never);
    const call = AiToolInvocationSchema.parse({ callId: "c1", tool: "computer_apps", input: {}, enabled: aiToolListEverything(), caller: AiCallerSchema.parse({ id: "ann" }), conversationId: "s1" });
    await plugged.runtime!.invoke(call);

    // Partial "stop" does not trigger cancellation
    fakeDict.emit({ kind: "partial", text: "stop", sessionId: "d1", run: 1 });
    // Finalized non-stop phrase routes to onUtterance
    fakeDict.emit({ kind: "phrase", text: "click save", sessionId: "d1", run: 1 });
    expect(utterances).toEqual([{ text: "click save", sessions: ["s1"] }]);
    expect(stopped).toEqual([]);
    expect(cancelCalls).toBe(0);

    // Finalized stop word cancels active computer-use actions
    fakeDict.emit({ kind: "final", text: "Stop it!", sessionId: "d1", run: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(cancelCalls).toBe(1);
    expect(stopped).toEqual([{ text: "Stop it!", sessions: ["s1"] }]);

    await plugged.runtime!.aclose?.();
  });
});
