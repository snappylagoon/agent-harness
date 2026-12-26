import { describe, expect, test } from "bun:test";

import { AGENT_START, AGENT_START_MAX, ChatFinishReason } from "@agent-harness/core";
import {
  STRESS_DEFAULT_SCRIPTS,
  STRESS_DEFAULT_SCRIPT_NAMES,
  STRESS_ORCH_MAX_CHILDREN,
  buildOrchChild,
  orchChildAsks,
  STRESS_SLOW_DRIP_MS,
  StressEventKind,
  StressFaultAt,
  StressFaultKind,
  StressSelectSource,
  defaultScriptName,
  loremText,
  mulberry32,
  parseControlLine,
  planStep,
  selectScript,
  stepFor,
  type StressScript,
  type StressStep,
} from "../../packages/plugin-providers/src/StressScript";

const kinds = (plan: ReturnType<typeof planStep>) => plan.map((e) => e.kind);
const textOf = (plan: ReturnType<typeof planStep>, kind: string) => plan.filter((e) => e.kind === kind).map((e) => e.text ?? "").join("");

describe("latency draw", () => {
  const cases: Array<[string, StressStep["latency"], (ms: number) => boolean]> = [
    ["fixed", { kind: "fixed", ms: 120 }, (ms) => ms === 120],
    ["uniform", { kind: "uniform", min: 50, max: 150 }, (ms) => ms >= 50 && ms <= 150],
    ["lognormal", { kind: "lognormal", mu: 4, sigma: 0.5 }, (ms) => ms > 0 && ms <= 600_000],
  ];
  test.each(cases)("%s stays in range", (_name, latency, inRange) => {
    for (let seed = 0; seed < 20; seed++) {
      const plan = planStep({ latency, text: "hi" }, { seed, callIndex: 0 });
      expect(inRange(plan[0]!.afterMs)).toBe(true);
    }
  });
  test.each(cases)("%s is seed-deterministic", (_name, latency) => {
    const step: StressStep = { latency, text: "x".repeat(100) };
    expect(planStep(step, { seed: 7, callIndex: 1 })).toEqual(planStep(step, { seed: 7, callIndex: 1 }));
  });
  test("a different seed gives a different plan", () => {
    const step: StressStep = { latency: { kind: "uniform", min: 0, max: 10_000 }, text: "x".repeat(100) };
    expect(planStep(step, { seed: 1, callIndex: 0 })).not.toEqual(planStep(step, { seed: 2, callIndex: 0 }));
  });
  test("firstTokenMs is added to the latency", () => {
    const plan = planStep({ latency: { kind: "fixed", ms: 100, firstTokenMs: 40 }, text: "hi" }, { seed: 1, callIndex: 0 });
    expect(plan[0]!.afterMs).toBe(140);
  });
});

describe("stream deltas", () => {
  test.each([
    [0, 0],
    [1, 1],
    [24, 1],
    [25, 2],
    [100, 5],
  ])("%d chars in 24-char deltas make %d text events", (len, count) => {
    const plan = planStep({ text: "a".repeat(len) }, { seed: 1, callIndex: 0 });
    expect(plan.filter((e) => e.kind === StressEventKind.TextDelta)).toHaveLength(count);
    expect(textOf(plan, StressEventKind.TextDelta)).toHaveLength(len);
  });
  test("event times never decrease and jitter stays in bounds", () => {
    const plan = planStep({ text: "a".repeat(2400), stream: { deltaChars: 24, deltaMs: 100, jitter: 0.5 } }, { seed: 3, callIndex: 0 });
    for (let i = 1; i < plan.length - 1; i++) {
      const gap = plan[i]!.afterMs - plan[i - 1]!.afterMs;
      expect(gap).toBeGreaterThanOrEqual(50);
      expect(gap).toBeLessThanOrEqual(150);
    }
  });
});

describe("thinking", () => {
  test.each([true, false])("signature %p", (signature) => {
    const plan = planStep({ thinking: { chars: 100, signature }, text: "ok" }, { seed: 1, callIndex: 0 });
    const thinking = plan.filter((e) => e.kind === StressEventKind.ThinkingDelta);
    expect(textOf(plan, StressEventKind.ThinkingDelta)).toHaveLength(100);
    expect(thinking.filter((e) => e.signature).length).toBe(signature ? 1 : 0);
    if (signature) expect(thinking[thinking.length - 1]!.signature).toBeDefined();
    expect(kinds(plan).indexOf(StressEventKind.TextDelta)).toBeGreaterThan(kinds(plan).lastIndexOf(StressEventKind.ThinkingDelta));
  });
});

describe("tools and finish", () => {
  test("a tool call starts, streams its JSON arguments and finishes with tool_calls", () => {
    const plan = planStep({ tools: [{ name: "bash", input: { command: "echo hello world, a long one" } }] }, { seed: 1, callIndex: 4 });
    expect(plan.find((e) => e.kind === StressEventKind.ToolCallStart)).toMatchObject({ name: "bash", index: 0, id: "call_4_0" });
    expect(JSON.parse(textOf(plan, StressEventKind.ToolArgsDelta))).toEqual({ command: "echo hello world, a long one" });
    expect(plan[plan.length - 1]).toMatchObject({ kind: StressEventKind.Finish, finishReason: ChatFinishReason.ToolCalls });
  });
  test("text only finishes with stop and the usage given", () => {
    const plan = planStep({ text: "hi", usage: { input: 5, output: 6 } }, { seed: 1, callIndex: 0 });
    expect(plan[plan.length - 1]).toMatchObject({ finishReason: ChatFinishReason.Stop, usage: { input: 5, output: 6 } });
  });
});

describe("faults", () => {
  const step = (kind: StressFaultKind, at: StressFaultAt, p?: number): StressStep => ({
    text: "a".repeat(240),
    tools: [{ name: "bash", input: { command: "echo a long enough command line here" } }],
    fault: { kind, at, ...(p === undefined ? {} : { p }) },
  });
  const terminal = [StressFaultKind.Http429, StressFaultKind.Http500, StressFaultKind.Validation, StressFaultKind.StreamCut, StressFaultKind.Hang];
  const points = [StressFaultAt.BeforeFirstChunk, StressFaultAt.MidText, StressFaultAt.MidToolArgs];
  const table = terminal.flatMap((kind) => points.map((at) => [kind, at] as const));

  test.each(table)("%s at %s ends with a fault event and no finish", (kind, at) => {
    const plan = planStep(step(kind, at), { seed: 1, callIndex: 0 });
    const last = plan[plan.length - 1]!;
    expect(last).toMatchObject({ kind: StressEventKind.Fault, fault: kind });
    expect(kinds(plan)).not.toContain(StressEventKind.Finish);
  });
  test("before_first_chunk emits nothing else", () => {
    expect(kinds(planStep(step(StressFaultKind.Http429, StressFaultAt.BeforeFirstChunk), { seed: 1, callIndex: 0 }))).toEqual([StressEventKind.Fault]);
  });
  test("mid_text keeps about half the text events and no tool call", () => {
    const plan = planStep(step(StressFaultKind.StreamCut, StressFaultAt.MidText), { seed: 1, callIndex: 0 });
    expect(plan.filter((e) => e.kind === StressEventKind.TextDelta)).toHaveLength(5);
    expect(kinds(plan)).not.toContain(StressEventKind.ToolCallStart);
  });
  test("mid_tool_args keeps the text, the tool start and part of the arguments", () => {
    const plan = planStep(step(StressFaultKind.StreamCut, StressFaultAt.MidToolArgs), { seed: 1, callIndex: 0 });
    const full = JSON.stringify({ command: "echo a long enough command line here" });
    expect(kinds(plan)).toContain(StressEventKind.ToolCallStart);
    const args = textOf(plan, StressEventKind.ToolArgsDelta);
    expect(args.length).toBeGreaterThan(0);
    expect(args.length).toBeLessThan(full.length);
  });
  test("truncated_args cuts the JSON and finishes with length", () => {
    const plan = planStep(step(StressFaultKind.TruncatedArgs, StressFaultAt.MidToolArgs), { seed: 1, callIndex: 0 });
    expect(() => JSON.parse(textOf(plan, StressEventKind.ToolArgsDelta))).toThrow();
    expect(plan[plan.length - 1]).toMatchObject({ kind: StressEventKind.Finish, finishReason: ChatFinishReason.Length });
  });
  test("slow_drip stretches every gap and still finishes", () => {
    const plan = planStep(step(StressFaultKind.SlowDrip, StressFaultAt.MidText), { seed: 1, callIndex: 0 });
    expect(plan[plan.length - 1]!.kind).toBe(StressEventKind.Finish);
    expect(plan[2]!.afterMs - plan[1]!.afterMs).toBeGreaterThanOrEqual(STRESS_SLOW_DRIP_MS * 0.7);
  });
  test("p=0 never fires", () => {
    for (let seed = 0; seed < 50; seed++) expect(kinds(planStep(step(StressFaultKind.Http500, StressFaultAt.MidText, 0), { seed, callIndex: 0 }))).not.toContain(StressEventKind.Fault);
  });
  test("p=1 and p omitted always fire", () => {
    for (let seed = 0; seed < 50; seed++) {
      expect(kinds(planStep(step(StressFaultKind.Http500, StressFaultAt.MidText, 1), { seed, callIndex: 0 }))).toContain(StressEventKind.Fault);
      expect(kinds(planStep(step(StressFaultKind.Http500, StressFaultAt.MidText), { seed, callIndex: 0 }))).toContain(StressEventKind.Fault);
    }
  });
  test("p=0.5 fires for some seeds and not for others", () => {
    const fired = Array.from({ length: 100 }, (_, seed) => kinds(planStep(step(StressFaultKind.Http500, StressFaultAt.MidText, 0.5), { seed, callIndex: 0 })).includes(StressEventKind.Fault));
    expect(fired.some(Boolean)).toBe(true);
    expect(fired.every(Boolean)).toBe(false);
  });
});

describe("lorem", () => {
  test.each([0, 1, 7, 200, 20_000])("gen lorem of %d chars is exact and deterministic", (chars) => {
    const plan = planStep({ text: { gen: "lorem", chars } }, { seed: "s", callIndex: 0 });
    const text = textOf(plan, StressEventKind.TextDelta);
    expect(text).toHaveLength(chars);
    expect(textOf(planStep({ text: { gen: "lorem", chars } }, { seed: "s", callIndex: 0 }), StressEventKind.TextDelta)).toBe(text);
  });
  test("loremText with the same seed repeats", () => {
    expect(loremText(50, mulberry32("a"))).toBe(loremText(50, mulberry32("a")));
  });
});

describe("control line", () => {
  const script: StressScript = { steps: [{ text: "hi" }] };
  test("a valid line gives the script", () => {
    expect(parseControlLine(`@stress ${JSON.stringify(script)}\nhello`)).toEqual({ kind: "ok", script });
  });
  test("a named reference gives the default script", () => {
    expect(parseControlLine(`@stress {"script":"chat"}`)).toEqual({ kind: "ok", script: STRESS_DEFAULT_SCRIPTS.chat! });
  });
  test.each([[undefined], [""], ["hello"], ["hello\n@stress {}"]])("no line in %p gives none", (text) => {
    expect(parseControlLine(text)).toEqual({ kind: "none" });
  });
  test.each([["@stress {bad"], ["@stress"], ['@stress {"steps":[]}'], ['@stress {"script":"nope"}']])("%p gives a typed error", (text) => {
    expect(parseControlLine(text).kind).toBe("error");
  });
});

describe("selection", () => {
  const control = `@stress {"steps":[{"text":"control"}]}`;
  const sessionId = "session-1";
  test("control line wins over metadata", () => {
    const sel = selectScript({ controlText: control, sessionMetadataScript: "tools", sessionId });
    expect(sel.source).toBe(StressSelectSource.Control);
    expect(sel.script.steps[0]!.text).toBe("control");
  });
  test("metadata wins over the default", () => {
    const sel = selectScript({ sessionMetadataScript: "tools", sessionId });
    expect(sel).toMatchObject({ source: StressSelectSource.Metadata, script: STRESS_DEFAULT_SCRIPTS.tools });
  });
  test("the default is chosen by the session id", () => {
    const sel = selectScript({ sessionId });
    expect(sel).toMatchObject({ source: StressSelectSource.Default, name: defaultScriptName(sessionId) });
  });
  test("a bad control line falls back and reports the error", () => {
    const sel = selectScript({ controlText: "@stress {bad", sessionMetadataScript: "tools", sessionId });
    expect(sel.source).toBe(StressSelectSource.Metadata);
    expect(sel.error).toBeDefined();
  });
  test("the hash default is stable and spreads over the names", () => {
    expect(defaultScriptName("abc")).toBe(defaultScriptName("abc"));
    const names = new Set(Array.from({ length: 200 }, (_, i) => defaultScriptName(`id-${i}`)));
    expect(names.size).toBe(STRESS_DEFAULT_SCRIPT_NAMES.length);
  });
});

describe("stepFor", () => {
  const a: StressStep = { text: "a" };
  const b: StressStep = { text: "b" };
  const table: Array<[string, StressScript, number, boolean, string | undefined]> = [
    ["first call", { steps: [a, b] }, 0, false, "a"],
    ["after tool results, next step", { steps: [a, b] }, 1, true, "b"],
    ["a new turn restarts at step 0", { steps: [a, b] }, 1, false, "a"],
    ["repeat_last is the default", { steps: [a, b] }, 5, true, "b"],
    ["cycle wraps", { steps: [a, b], then: "cycle" }, 2, true, "a"],
    ["stop serves the final text", { steps: [a, b], then: "stop", finalText: "end" }, 2, true, "end"],
    ["stop defaults to done", { steps: [a, b], then: "stop" }, 2, true, "done"],
  ];
  test.each(table)("%s", (_name, script, count, hasResults, text) => {
    expect(stepFor(script, count, hasResults).text).toBe(text);
  });
});

describe("orchestrator scripts", () => {
  const spawned = (script: StressScript) => (script.steps[0]!.tools ?? []).map((tool) => String(tool.input["task"]));
  const lead = (line: string) => {
    const parsed = parseControlLine(line);
    if (parsed.kind !== "ok") throw new Error(JSON.stringify(parsed));
    return parsed.script;
  };

  test.each([1, 3, 12, 64])("a lead with %d children spawns that many distinct children", (children) => {
    const calls = lead(`@stress {"script":"orch","children":${children}}`).steps[0]!.tools!;
    const batches = calls.map((call) => {
      expect(call.name).toBe(AGENT_START);
      const batch = call.input["agents"] as { agent: string; task: string }[];
      expect(batch.length).toBeLessThanOrEqual(AGENT_START_MAX);
      return batch;
    });
    const tasks = batches.flat().map(({ task }) => task);
    expect(tasks).toHaveLength(children);
    expect(new Set(tasks).size).toBe(children);
    expect(tasks.every((task) => task.startsWith('@stress {"script":"orch_child"'))).toBe(true);
  });

  test("a lead ends its turn with an answer and never starts the children again in a later turn", () => {
    const script = lead('@stress {"script":"orch","children":2}');
    expect(script.steps).toHaveLength(2);
    expect(stepFor(script, 0, false, true).tools).toBeUndefined();
    expect(stepFor(script, 0, false, false).tools?.[0]?.input["agents"]).toHaveLength(2);
  });

  test("the fanout script still has 3 children", () => {
    expect(spawned(lead('@stress {"script":"fanout"}'))).toHaveLength(3);
  });

  test.each([
    ["a child count on a script that has none", '@stress {"script":"chat","children":2}', "takes no children"],
    ["a count of zero", '@stress {"script":"orch","children":0}', "children"],
    ["a count over the limit", `@stress {"script":"orch","children":${STRESS_ORCH_MAX_CHILDREN + 1}}`, "children"],
    ["a child index on the lead", '@stress {"script":"orch","index":1}', "takes no index"],
    ["a share over 1", '@stress {"script":"orch","askShare":2}', "askShare"],
  ])("%s is refused", (_name, line, message) => {
    const parsed = parseControlLine(line);
    expect(parsed.kind).toBe("error");
    expect(parsed.kind === "error" ? parsed.message : "").toContain(message);
  });

  test.each(Array.from({ length: 12 }, (_, index) => index))("child %d has a thinking block, 3 to 6 tool calls, a final answer and ends", (index) => {
    const script = buildOrchChild(index, 0);
    const calls = script.steps.flatMap((step) => step.tools ?? []);
    expect(script.steps[0]!.thinking).toBeDefined();
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls.length).toBeLessThanOrEqual(6);
    expect(script.steps.every((step) => (step.tools ?? []).length <= 1)).toBe(true);
    expect(new Set(calls.map((call) => call.name))).toEqual(new Set(["file_read", "bash"]));
    expect(script.steps[script.steps.length - 1]!.text).toBeDefined();
    expect(script.then).toBe("stop");
    expect(buildOrchChild(index, 0)).toEqual(script);
  });

  test.each([[0.25, 25], [0.5, 50], [0, 0], [1, 100]])("share %d makes %d of 100 children ask first", (share, asking) => {
    const asks = Array.from({ length: 100 }, (_, index) => orchChildAsks(index, share));
    expect(asks.filter(Boolean)).toHaveLength(asking);
    const first = (index: number) => buildOrchChild(index, share).steps[0]!.tools![0]!.name;
    expect(asks.map((_, index) => first(index) !== "file_read" && first(index) !== "bash")).toEqual(asks);
  });
});
