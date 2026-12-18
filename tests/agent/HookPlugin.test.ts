import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { HOOK_DEFAULTS, HookDecisionKind, HookDispatcher, HookEvent, HookKind, builtinHook } from "@agent-harness/agent/hooks/index";
import type { HookDecision, HookHandler, HookInput, HookPayload, HookRecord } from "@agent-harness/agent/hooks/index";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const base = { session_id: "s1", tenant: "t1", turn_id: "turn-1", at: "2031-05-06T07:08:09.000Z", seq: 1 };
const pre = (input: Record<string, unknown> = {}, turn = "turn-1"): HookPayload =>
  ({ ...base, turn_id: turn, event: HookEvent.PreToolUse, tool_name: "bash", tool_use_id: "u1", tool_input: input, step: 1, access: null }) as HookPayload;
const post = (output: unknown): HookPayload =>
  ({ ...base, event: HookEvent.PostToolUse, tool_name: "bash", tool_use_id: "u1", tool_input: {}, tool_response: output, step: 1, access: null }) as unknown as HookPayload;

const gate = (id: string, handler: HookHandler, extra: Partial<HookInput> = {}): HookInput => ({ id, event: HookEvent.PreToolUse, handler, kind: HookKind.Gate, ...extra });
const says = (decision: HookDecision): HookHandler => () => decision;
const plug = (name: string, id: string, handler: HookHandler, extra: Partial<HookInput> = {}): [string, HookInput] => [name, gate(`plugin:${name}:${id}`, handler, extra)];
const addPlugin = (d: HookDispatcher, [name, input]: [string, HookInput]): void => void d.registerPlugin(name, input);

const allow = { decision: HookDecisionKind.Allow };
const ask = { decision: HookDecisionKind.Ask, reason: "builtin asks" };
const block = { decision: HookDecisionKind.Block, reason: "builtin blocks" };

describe("dispatch order", () => {
  test("builtin, plugin A, plugin B, then the agent, then the run", async () => {
    const shared = new HookDispatcher();
    const run = new HookDispatcher({ parent: shared });
    const ran: string[] = [];
    const at = (id: string): HookHandler => () => void ran.push(id);
    run.register(gate("run", at("run")));
    shared.register(gate("agent", at("agent")));
    addPlugin(shared, plug("a", "g", at("a")));
    shared.register(builtinHook(gate("core", at("builtin"))));
    addPlugin(shared, plug("b", "g", at("b")));
    await run.gate(HookEvent.PreToolUse, pre());
    expect(ran).toEqual(["builtin", "a", "b", "agent", "run"]);
    expect(run.hooks().map((spec) => spec.id)).toEqual(["core", "plugin:a:g", "plugin:b:g", "agent", "run"]);
  });

  test("a plain object that says builtin: true is not built-in", () => {
    const d = new HookDispatcher();
    d.register(gate("plain", () => undefined, { builtin: true } as Partial<HookInput>));
    d.register(builtinHook(gate("core", () => undefined)));
    expect(d.hooks().map((spec) => [spec.id, spec.builtin])).toEqual([["core", true], ["plain", false]]);
  });

  test("a plain hook that claims builtin counts against the cap", async () => {
    const d = new HookDispatcher({ maxInvocationsPerTurn: 1 });
    d.register(gate("plain", says(allow), { builtin: true } as Partial<HookInput>));
    expect((await d.gate(HookEvent.PreToolUse, pre())).decision).toBe("allow");
    expect((await d.gate(HookEvent.PreToolUse, pre())).decision).toBe("block");
  });
});

describe("plugin verdicts and built-ins", () => {
  test.each<[string, HookDecision | undefined, HookDecision, HookDecisionKind]>([
    ["plugin allow does not beat a builtin ask", ask, allow, "ask"],
    ["plugin allow does not beat a builtin block", block, allow, "block"],
    ["plugin allow alone is a defer", undefined, allow, "defer"],
    ["plugin ask is an ask", undefined, { decision: HookDecisionKind.Ask }, "ask"],
    ["plugin block blocks", undefined, { decision: HookDecisionKind.Block, reason: "no" }, "block"],
  ])("%s", async (_name, builtin, plugin, decision) => {
    const d = new HookDispatcher();
    if (builtin !== undefined) {
      d.register(builtinHook(gate("core", says(builtin))));
    }
    addPlugin(d, plug("p", "g", says(plugin)));
    const verdict = await d.gate(HookEvent.PreToolUse, pre());
    expect(verdict.decision).toBe(decision);
    if (builtin === undefined && decision !== "defer") {
      expect(verdict.reason).toContain("plugin p");
    }
  });

  test("a plugin modify re-runs the builtins: a builtin block on the modified input blocks", async () => {
    const d = new HookDispatcher();
    const seen: unknown[] = [];
    d.register(builtinHook(gate("core", (given) => (seen.push(given["tool_input"]), (given["tool_input"] as { command: string }).command === "rm" ? block : undefined))));
    addPlugin(d, plug("p", "g", says({ modified_input: { command: "rm" } })));
    const verdict = await d.gate(HookEvent.PreToolUse, pre({ command: "ls" }));
    expect(seen).toEqual([{ command: "ls" }, { command: "rm" }]);
    expect(verdict).toMatchObject({ decision: "block", blockedBy: "core" });
  });

  test("the scrub runs last on the final output, after every plugin modify", async () => {
    const d = new HookDispatcher();
    d.register(builtinHook({ id: "scrub", event: HookEvent.PostToolUse, kind: HookKind.Gate, handler: (given) => ({ modified_output: String(given["tool_response"]).replace("SECRET", "[x]") }) }));
    d.registerPlugin("p", { id: "plugin:p:o", event: HookEvent.PostToolUse, kind: HookKind.Gate, handler: () => ({ modified_output: "out SECRET" }) });
    const verdict = await d.gate(HookEvent.PostToolUse, post("raw"));
    expect(verdict.modifiedOutput).toBe("out [x]");
  });

  test("the re-runs of one gate call are bounded", async () => {
    const d = new HookDispatcher();
    let guard = 0;
    d.register(builtinHook(gate("core", () => void (guard += 1))));
    for (let at = 0; at < 10; at += 1) {
      addPlugin(d, plug("p", `m${at}`, says({ modified_input: { n: at } })));
    }
    await d.gate(HookEvent.PreToolUse, pre());
    expect(guard).toBe(1 + HOOK_DEFAULTS.maxPluginReruns);
  });
});

describe("a plugin failure fails closed and names the plugin", () => {
  test.each<[string, HookHandler]>([
    ["a throw", () => { throw new Error("boom"); }],
    ["a timeout", async () => { await sleep(300); return allow; }],
    ["a malformed result", (() => ({ decision: "maybe" })) as unknown as HookHandler],
  ])("%s", async (_name, handler) => {
    const d = new HookDispatcher();
    addPlugin(d, plug("p", "g", handler, { timeoutMs: 20, failure: "open" }));
    const records: HookRecord[] = [];
    const verdict = await d.gate(HookEvent.PreToolUse, pre(), { record: (one) => void records.push(one) });
    expect(verdict).toMatchObject({ decision: "block", blockedBy: "plugin:p:g" });
    expect(verdict.reason).toContain("plugin p");
    expect(records.some((one) => one.kind === AiAgentEventKind.HookFailed && one.blocked)).toBe(true);
  });

  test("the timeout is clamped to 5000 ms, defaults to 2000 ms, and a gate is always closed", () => {
    const d = new HookDispatcher();
    expect(d.registerPlugin("p", gate("plugin:p:a", () => undefined, { timeoutMs: 999_999, failure: "open" }))).toMatchObject({ timeoutMs: 5000, failure: "closed", builtin: false });
    expect(d.registerPlugin("p", gate("plugin:p:b", () => undefined)).timeoutMs).toBe(2000);
  });
});

describe("budget, breaker, cancel and removal", () => {
  test("a plugin has its own budget of 50 per turn, apart from the global cap of 200", async () => {
    const d = new HookDispatcher();
    addPlugin(d, plug("p", "g", says(allow)));
    d.register(gate("mine", says(allow)));
    const verdicts: string[] = [];
    for (let at = 0; at < 51; at += 1) {
      verdicts.push((await d.gate(HookEvent.PreToolUse, pre())).decision);
    }
    expect(verdicts.slice(0, 50).every((one) => one === "allow")).toBe(true);
    expect(verdicts[50]).toBe("block");
    const last = await d.gate(HookEvent.PreToolUse, pre());
    expect(last.reason).toContain("budget of 50");
    expect(d.stats().invocations).toBeLessThan(HOOK_DEFAULTS.maxInvocationsPerTurn);
    d.endTurn("turn-1");
    expect((await d.gate(HookEvent.PreToolUse, pre())).decision).toBe("allow");
  });

  test("an observer over its budget is skipped", async () => {
    const d = new HookDispatcher({ maxPluginInvocationsPerTurn: 1 });
    let seen = 0;
    d.registerPlugin("p", { id: "plugin:p:o", event: HookEvent.PreToolUse, handler: () => void (seen += 1) });
    for (let at = 0; at < 3; at += 1) {
      d.emit(HookEvent.PreToolUse, pre());
      await d.idle("turn-1", 1000);
    }
    expect(seen).toBe(1);
  });

  test("the breaker trips after N failures, blocks the plugin's gate, and enablePlugin resets it", async () => {
    const d = new HookDispatcher({ pluginBreakerThreshold: 3 });
    let failing = true;
    addPlugin(d, plug("p", "g", () => { if (failing) { throw new Error("boom"); } return undefined; }));
    for (let at = 0; at < 3; at += 1) {
      expect((await d.gate(HookEvent.PreToolUse, pre())).decision).toBe("block");
    }
    expect(d.pluginStatus("p")).toMatchObject({ consecutiveFailures: 3, disabled: true });
    failing = false;
    expect((await d.gate(HookEvent.PreToolUse, pre())).decision).toBe("block");
    expect(d.enablePlugin("p")).toBe(true);
    expect(d.pluginStatus("p")).toMatchObject({ consecutiveFailures: 0, disabled: false });
    expect((await d.gate(HookEvent.PreToolUse, pre())).ran).toBe(1);
  });

  test.each<[string, "gate" | "observer", boolean]>([
    ["closed gate: its own verdict", "gate", false],
    ["open gate: block naming the plugin, handler not called", "gate", true],
    ["closed observer: runs", "observer", false],
    ["open observer: skipped, no verdict, handler not called", "observer", true],
  ])("the breaker, %s", async (_name, kind, open) => {
    const d = new HookDispatcher({ pluginBreakerThreshold: 1 });
    let calls = 0;
    let failing = open;
    const handler: HookHandler = () => { calls += 1; if (failing) { throw new Error("boom"); } return { decision: HookDecisionKind.Ask }; };
    if (kind === "gate") {
      addPlugin(d, plug("p", "g", handler));
      await d.gate(HookEvent.PreToolUse, pre());
    } else {
      d.registerPlugin("p", { id: "plugin:p:o", event: HookEvent.PreToolUse, handler });
      d.emit(HookEvent.PreToolUse, pre());
      await d.idle("turn-1", 1000);
    }
    expect(d.pluginStatus("p").disabled).toBe(open);
    failing = false;
    calls = 0;
    if (kind === "gate") {
      const verdict = await d.gate(HookEvent.PreToolUse, pre());
      expect(verdict.decision).toBe(open ? HookDecisionKind.Block : HookDecisionKind.Ask);
      if (open) {
        expect(verdict.reason).toContain("plugin p");
        expect(verdict.reason).toContain("disabled");
      }
    } else {
      d.emit(HookEvent.PreToolUse, pre());
      await d.idle("turn-1", 1000);
    }
    expect(calls).toBe(open ? 0 : 1);
  });

  test("a built-in block wins over a plugin ask in the same call", async () => {
    const d = new HookDispatcher();
    d.register(builtinHook(gate("core", says(block))));
    addPlugin(d, plug("p", "g", says({ decision: HookDecisionKind.Ask })));
    expect((await d.gate(HookEvent.PreToolUse, pre())).decision).toBe(HookDecisionKind.Block);
  });

  test("unmatched calls spend no budget", async () => {
    const d = new HookDispatcher({ maxPluginInvocationsPerTurn: 2 });
    addPlugin(d, plug("p", "g", says({ decision: HookDecisionKind.Ask }), { matcher: "other" }));
    for (let at = 0; at < 60; at += 1) {
      await d.gate(HookEvent.PreToolUse, pre());
    }
    expect(d.pluginStatus("p").invocations).toBe(0);
  });

  test("a success resets the consecutive count", async () => {
    const d = new HookDispatcher({ pluginBreakerThreshold: 2 });
    let fail = true;
    addPlugin(d, plug("p", "g", () => { if (fail) { throw new Error("x"); } return undefined; }));
    await d.gate(HookEvent.PreToolUse, pre());
    fail = false;
    await d.gate(HookEvent.PreToolUse, pre());
    expect(d.pluginStatus("p")).toMatchObject({ consecutiveFailures: 0, disabled: false });
  });

  test("a cancelled turn discards the verdict and records nothing", async () => {
    const d = new HookDispatcher();
    let cancel = true;
    addPlugin(d, plug("p", "g", async () => { if (cancel) { d.cancelTurn("turn-1"); } return { decision: HookDecisionKind.Block }; }));
    const records: HookRecord[] = [];
    const verdict = await d.gate(HookEvent.PreToolUse, pre(), { record: (one) => void records.push(one) });
    expect(verdict.decision).toBe("defer");
    expect(records.some((one) => one.kind === AiAgentEventKind.HookCompleted)).toBe(false);
    cancel = false;
    d.endTurn("turn-1");
    expect((await d.gate(HookEvent.PreToolUse, pre())).decision).toBe("block");
  });

  test("an aborted turn signal discards the verdict", async () => {
    const d = new HookDispatcher();
    addPlugin(d, plug("p", "g", says({ decision: HookDecisionKind.Block })));
    const control = new AbortController();
    control.abort();
    expect((await d.gate(HookEvent.PreToolUse, pre(), { signal: control.signal })).decision).toBe("defer");
  });

  test("unregisterPlugin removes only that plugin's hooks, and a late verdict is dropped", async () => {
    const d = new HookDispatcher();
    d.register(builtinHook(gate("core", () => undefined)));
    d.register(gate("agent", () => undefined));
    addPlugin(d, plug("q", "g", () => undefined));
    addPlugin(d, plug("p", "g", async () => { await sleep(30); return { decision: HookDecisionKind.Block }; }));
    const pending = d.gate(HookEvent.PreToolUse, pre());
    await sleep(5);
    expect(d.unregisterPlugin("p")).toBe(1);
    expect((await pending).decision).toBe("defer");
    expect(d.hooks().map((spec) => spec.id)).toEqual(["core", "plugin:q:g", "agent"]);
  });
});

describe("protected ids", () => {
  test.each<[string, string, string]>([
    ["a builtin: id", "p", "builtin:secret_scrub"],
    ["another plugin's prefix", "p", "plugin:q:g"],
    ["a bare id", "p", "g"],
    ["only the prefix", "p", "plugin:p:"],
  ])("a plugin cannot register %s", (_name, plugin, id) => {
    expect(() => new HookDispatcher().registerPlugin(plugin, gate(id, () => undefined))).toThrow("starts with");
  });

  test("a plugin cannot register a minted builtin, nor a name with a colon", () => {
    const d = new HookDispatcher();
    expect(() => d.registerPlugin("p", builtinHook(gate("plugin:p:g", () => undefined)))).toThrow("built-in");
    expect(() => d.registerPlugin("a:b", gate("plugin:a:b:g", () => undefined))).toThrow("plugin name");
  });

  test("unregisterPlugin cannot remove a core hook", () => {
    const d = new HookDispatcher();
    d.register(builtinHook(gate("builtin:core", () => undefined)));
    expect(d.unregisterPlugin("builtin:core")).toBe(0);
    expect(d.unregisterPlugin("core")).toBe(0);
    expect(d.hooks()).toHaveLength(1);
  });
});
