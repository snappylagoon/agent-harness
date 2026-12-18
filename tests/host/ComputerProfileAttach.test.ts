import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import { AiCallerSchema } from "@agent-harness/core";
import type { ComputerProfileRestriction } from "@agent-harness/core";
import type { Bus } from "@agent-harness/event-bus";
import type { IComputerAutomationPort, IComputerGeneration } from "@agent-harness/kernel";
import { bootHarness } from "@agent-harness/kernel";

import { computerProfileRefusal, createComputerAutomationPort, type ComputerPortDeps } from "../../packages/host/src/computer/Port";
import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";
import { FAKE_WINDOWS } from "../fixtures/computer-fake/Engine";

// Computer access profiles at attach (docs/COMPUTER.md): the port refuses a window the profile does not allow, before the journal, and never says the patterns.

setDefaultTimeout(60_000);
const caller = AiCallerSchema.parse({ id: "ann" });
const controller = { controllerInstanceId: "c1", controllerEpoch: 1 };
const PATTERN = "process:notes.exe";
const SECRET_PATTERN = "title:*secret-pattern*";
const PROFILE_ID = "profile-id-7";
const profile = (mode: "allow_list" | "deny_list", patterns: readonly string[]) => ({ id: PROFILE_ID, name: "Office", revision: "abc123abc123", mode, patterns });
const restrictionOf = (mode: "allow_list" | "deny_list", patterns: readonly string[]): ComputerProfileRestriction => ({ profiles: [profile(mode, patterns)] });

type Options = { restriction?: () => Promise<ComputerProfileRestriction | undefined>; known?: boolean };
function fixture(options: Options = {}) {
  const seen: Record<string, unknown>[] = [];
  const session = { id: "s1", tenant: "t", sessionType: "chat" };
  const services = { sessionId: "s1", turnId: "turn1", run: async (_scope: unknown, work: (env: unknown) => unknown) => work({}) };
  const deps = {
    relay: { authority: () => ({ tenant: "t", controller }) },
    bus: async () => ({}) as Bus,
    turn: () => ({ session, services }),
    os: () => true,
    elevated: () => false,
    restriction: options.restriction ?? (async () => undefined),
    describeWindow: options.known === false ? () => undefined : (windowId: string) => FAKE_WINDOWS.find((window) => window.windowId === windowId),
    ops: { prepare: async (_env: unknown, input: Record<string, unknown>) => { seen.push(input); return { id: "a1" }; } },
  } as unknown as ComputerPortDeps;
  return { port: createComputerAutomationPort(deps), seen };
}
const attach = (port: IComputerAutomationPort, windowId: string) => (port.begin("s1", "turn1") as IComputerGeneration).prepare({ callId: "c", caller, action: { kind: "attach", windowId, mode: "observe" } });
const message = (promise: Promise<unknown>) => promise.then(() => "none", (error: Error) => error.message);

describe("attach under a profile", () => {
  // w1 is notes.exe titled Notes, w2 is calc.exe titled Calculator
  test.each([
    ["a deny list naming the process", "deny_list", [PATTERN], "w1", "refused", "is in the deny list of profile Office"],
    ["a deny list naming the title", "deny_list", ["title:calc*"], "w2", "refused", "is in the deny list of profile Office"],
    ["a deny list naming another window", "deny_list", [PATTERN], "w2", "allowed", ""],
    ["an allow list without the window", "allow_list", [PATTERN], "w2", "refused", "is not in the allow list of profile Office"],
    ["an allow list with the window", "allow_list", [PATTERN], "w1", "allowed", ""],
  ] as const)("%s", async (_name, mode, patterns, windowId, outcome, text) => {
    const { port, seen } = fixture({ restriction: async () => restrictionOf(mode, patterns) });
    const result = await message(attach(port, windowId));
    if (outcome === "allowed") {
      expect(result).toBe("none");
      expect(seen).toHaveLength(1);
    } else {
      expect(result).toContain("rule: profile_refused:");
      expect(result).toContain(text);
      expect(seen).toHaveLength(0);
    }
  });

  test("no profile: attach is allowed", async () => {
    const { port, seen } = fixture();
    expect(await message(attach(port, "w1"))).toBe("none");
    expect(seen).toHaveLength(1);
  });

  test("a restriction with unknown window facts refuses (fail closed) and calls no journal", async () => {
    const { port, seen } = fixture({ known: false, restriction: async () => restrictionOf("deny_list", [PATTERN]) });
    expect(await message(attach(port, "w2"))).toContain("rule: profile_refused:");
    expect(seen).toHaveLength(0);
  });

  test("unknown window facts with no restriction are not refused", async () => {
    const { port } = fixture({ known: false });
    expect(await message(attach(port, "w2"))).toBe("none");
  });

  test("the restriction is read lazily: begin does not await it, a restriction that never resolves does not stall begin", () => {
    let reads = 0;
    const { port } = fixture({ restriction: () => { reads++; return new Promise(() => undefined); } });
    expect("unavailable" in port.begin("s1", "turn1")).toBe(false);
    expect(reads).toBe(0);
  });
});

describe("the refusal text", () => {
  test.each([
    ["no restriction", undefined, { title: "T", processName: "p.exe" }, undefined],
    ["a process in a deny list", restrictionOf("deny_list", [PATTERN]), { title: "T", processName: "notes.exe" }, "rule: profile_refused: notes.exe is in the deny list of profile Office"],
    ["a window out of an allow list", restrictionOf("allow_list", [PATTERN]), { title: "T", processName: "p.exe" }, "rule: profile_refused: p.exe is not in the allow list of profile Office"],
  ] as const)("%s", (_name, restriction, window, expected) => {
    expect(computerProfileRefusal(restriction, window)).toBe(expected);
  });

  test("it never carries a pattern or a profile id", () => {
    const refused = [
      computerProfileRefusal(restrictionOf("deny_list", [PATTERN, SECRET_PATTERN]), { title: "T", processName: "notes.exe" }),
      computerProfileRefusal(restrictionOf("allow_list", [PATTERN, SECRET_PATTERN]), { title: "T", processName: "p.exe" }),
      computerProfileRefusal(restrictionOf("deny_list", [PATTERN, SECRET_PATTERN]), undefined),
    ].join("\n");
    for (const leak of [PATTERN, SECRET_PATTERN, "secret-pattern", PROFILE_ID, "abc123abc123"]) expect(refused).not.toContain(leak);
  });
});

describe("through the computer-tools plugin", () => {
  const dirs: string[] = [];
  afterAll(() => { for (const dir of dirs.splice(0)) try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* held */ } });
  const PLUGIN = { id: "computer-tools", module: "@agent-harness/plugin-computer-tools/Tools" };
  const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;

  async function run(windowId: string, mode: "allow_list" | "deny_list") {
    const dir = mkdtempSync(join(tmpdir(), "host-cpa-")); dirs.push(dir);
    const { port } = fixture({ restriction: async () => restrictionOf(mode, [PATTERN, SECRET_PATTERN]) });
    const kernel = await bootHarness({ plugins: [PLUGIN] as never, baseUrl, reload: { cacheDir: dir } });
    (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("computerAutomation", port);
    const plugged = await pluginTurnTools(kernel, { id: "s1" }, { turnId: "turn1" });
    const call = AiToolInvocationSchema.parse({ callId: "c1", tool: "computer_attach", input: { window_id: windowId, mode: "observe" }, enabled: aiToolListEverything(), caller, conversationId: "s1" });
    const specs = await plugged.runtime?.tools(aiToolListEverything() as never);
    const output = JSON.stringify(await plugged.runtime?.invoke(call));
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
    return { output, specs: JSON.stringify(specs) };
  }

  test.each([
    ["a refused attach", "w1", "deny_list", true],
    ["an allowed attach", "w2", "deny_list", false],
  ] as const)("%s shows neither a pattern nor a profile id, and no input schema has a profile property", async (_name, windowId, mode, refused) => {
    const { output, specs } = await run(windowId, mode);
    expect(output.includes("profile_refused")).toBe(refused);
    for (const leak of [PATTERN, SECRET_PATTERN, "secret-pattern", PROFILE_ID, "abc123abc123"]) expect(output).not.toContain(leak);
    expect(specs).not.toMatch(/"[a-z_]*profile[a-z_]*"\s*:\s*\{/i);
  });
});
