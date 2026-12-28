import "@agent-harness/host/PluginBindings";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_MAX_MODEL_STREAMS, DEFAULT_MAX_RUNNING_DELEGATES, defaultRunningDelegates, maxModelStreams, raiseHostLimits } from "@agent-harness/agent/Slots";
import { AiCallErrorKind, AiErrorCode, ChatFinishReason, type ChatRequest } from "@agent-harness/core";
import type { ChatRoute, ChatStreamItem } from "@agent-harness/core/Execution";
import { bootHarness } from "@agent-harness/kernel";
import { StressBinding, StressModel, controlTail, sleep } from "../../plugins/providers/src/Stress";
import { StressFaultKind, StressFaultAt, type StressScript } from "../../plugins/providers/src/StressScript";

const ROUTE = {} as ChatRoute;
const dirs: string[] = [];

afterEach(() => {
  raiseHostLimits();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function request(user: string, more: unknown[] = [], model: string = StressModel.MockFast): ChatRequest {
  return { model, messages: [{ role: "user", content: user }, ...more] } as unknown as ChatRequest;
}

function control(script: unknown, ...rest: string[]): string {
  return `@stress ${JSON.stringify(script)}${rest.length > 0 ? `\n${rest.join("\n")}` : ""}`;
}

async function collect(binding: StressBinding, req: ChatRequest, signal?: AbortSignal): Promise<ChatStreamItem[]> {
  const items: ChatStreamItem[] = [];
  for await (const item of binding.stream(req, ROUTE, signal)) items.push(item);
  return items;
}

type Delta = { content?: string; reasoning?: string; reasoning_details?: { signature?: string }[]; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] };
const deltas = (items: ChatStreamItem[]): Delta[] => items.filter((i) => "chunk" in i).map((i) => (i as { chunk: { choices: { delta: Delta }[] } }).chunk.choices[0]!.delta);
const finishOf = (items: ChatStreamItem[]) => items.flatMap((i) => ("chunk" in i ? [(i.chunk.choices[0] as { finish_reason: string | null }).finish_reason] : [])).filter((f) => f !== null).at(-1);
const textOf = (items: ChatStreamItem[]) => deltas(items).map((d) => d.content ?? "").join("");
const errorOf = (items: ChatStreamItem[]) => items.find((i) => "retryable" in i) as { kind: string; code: string; retryable: boolean; status?: number; errorType?: string } | undefined;

const step = (fields: Record<string, unknown>): StressScript => ({ steps: [fields] }) as StressScript;

describe("the stress binding: streams", () => {
  test("text arrives in deltas of the configured size", async () => {
    const items = await collect(new StressBinding(), request(control(step({ stream: { deltaChars: 10, deltaMs: 0 }, text: { gen: "lorem", chars: 35 } }))));
    const pieces = deltas(items).flatMap((d) => (d.content === undefined ? [] : [d.content]));
    expect(pieces.map((p) => p.length)).toEqual([10, 10, 10, 5]);
    expect(finishOf(items)).toBe(ChatFinishReason.Stop);
  });

  test.each([
    ["with a signature", true],
    ["without a signature", false],
  ])("a thinking block %s", async (_name, signature) => {
    const items = await collect(new StressBinding(), request(control(step({ stream: { deltaMs: 0 }, thinking: { chars: 60, signature }, text: "ok" }))));
    const details = deltas(items).flatMap((d) => d.reasoning_details ?? []);
    expect(deltas(items).map((d) => d.reasoning ?? "").join("")).toHaveLength(60);
    expect(details.some((d) => d.signature !== undefined)).toBe(signature);
  });

  test.each(["file_read", "bash", "agent_builder", "ask_question", "write_file"])("a call of the tool %s arrives as tool_calls pieces", async (name) => {
    const items = await collect(new StressBinding(), request(control(step({ stream: { deltaMs: 0 }, tools: [{ name, input: { a: "b".repeat(40) } }] }))));
    const pieces = deltas(items).flatMap((d) => d.tool_calls ?? []);
    expect(pieces[0]?.function?.name).toBe(name);
    expect(JSON.parse(pieces.map((p) => p.function?.arguments ?? "").join(""))).toEqual({ a: "b".repeat(40) });
    expect(finishOf(items)).toBe(ChatFinishReason.ToolCalls);
  });

  test("generate folds the stream into a result", async () => {
    const result = (await new StressBinding().generate(request(control(step({ stream: { deltaMs: 0 }, text: "hello", tools: [{ name: "bash", input: { command: "ls" } }], usage: { input: 7, output: 3 } }))), ROUTE)) as {
      choices: { message: { content: string; tool_calls: { function: { name: string; arguments: string } }[] } }[];
      usage: { prompt_tokens: number };
    };
    expect(result.choices[0]!.message.content).toBe("hello");
    expect(result.choices[0]!.message.tool_calls[0]!.function).toEqual({ name: "bash", arguments: '{"command":"ls"}' });
    expect(result.usage.prompt_tokens).toBe(7);
  });
});

describe("the stress binding: faults", () => {
  test.each([
    [StressFaultKind.Http429, AiCallErrorKind.Throttle, AiErrorCode.RateLimited, true, 429],
    [StressFaultKind.Http500, AiCallErrorKind.Transport, AiErrorCode.HttpError, true, 500],
    [StressFaultKind.Validation, AiCallErrorKind.Request, AiErrorCode.InvalidRequest, false, 400],
  ])("%s yields an error before the first chunk", async (kind, errorKind, code, retryable, status) => {
    const items = await collect(new StressBinding(), request(control(step({ text: "never", fault: { kind, at: StressFaultAt.BeforeFirstChunk } }))));
    expect(items).toHaveLength(1);
    expect(errorOf(items)).toMatchObject({ kind: errorKind, code, retryable, status });
  });

  test("an error in the middle of the text follows some chunks", async () => {
    const items = await collect(new StressBinding(), request(control(step({ stream: { deltaChars: 5, deltaMs: 0 }, text: { gen: "lorem", chars: 50 }, fault: { kind: StressFaultKind.Http500, at: StressFaultAt.MidText } }))));
    expect(textOf(items).length).toBeGreaterThan(0);
    expect(textOf(items).length).toBeLessThan(50);
    expect(errorOf(items)?.code).toBe(AiErrorCode.HttpError);
  });

  test("stream_cut ends the stream with no finish and no error", async () => {
    const items = await collect(new StressBinding(), request(control(step({ stream: { deltaChars: 5, deltaMs: 0 }, text: { gen: "lorem", chars: 50 }, fault: { kind: StressFaultKind.StreamCut, at: StressFaultAt.MidText } }))));
    expect(textOf(items).length).toBeGreaterThan(0);
    expect(finishOf(items)).toBeUndefined();
    expect(errorOf(items)).toBeUndefined();
  });

  test("truncated_args gives cut arguments and the length finish", async () => {
    const items = await collect(new StressBinding(), request(control(step({ stream: { deltaMs: 0 }, tools: [{ name: "bash", input: { command: "echo hello world" } }], fault: { kind: StressFaultKind.TruncatedArgs } }))));
    const args = deltas(items).flatMap((d) => d.tool_calls ?? []).map((p) => p.function?.arguments ?? "").join("");
    expect(() => JSON.parse(args)).toThrow();
    expect(finishOf(items)).toBe(ChatFinishReason.Length);
  });

  test("hang never resolves until the signal aborts, then ends", async () => {
    const controller = new AbortController();
    let done = false;
    const run = collect(new StressBinding(), request(control(step({ fault: { kind: StressFaultKind.Hang } }))), controller.signal).then((items) => {
      done = true;
      return items;
    });
    await Bun.sleep(30);
    expect(done).toBe(false);
    controller.abort();
    expect(await run).toEqual([]);
  });

  test("slow_drip still delivers the whole text", async () => {
    const items = await collect(new StressBinding(), request(control(step({ stream: { deltaChars: 10 }, text: { gen: "lorem", chars: 30 }, fault: { kind: StressFaultKind.SlowDrip } }))));
    expect(textOf(items)).toHaveLength(30);
    expect(finishOf(items)).toBe(ChatFinishReason.Stop);
  });
});

describe("the stress binding: abort and timers", () => {
  test("an abort clears the pending timer", async () => {
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    const live = new Set<unknown>();
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      const handle = realSet(() => {
        live.delete(handle);
        fn();
      }, ms);
      live.add(handle);
      return handle;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((handle: never) => {
      live.delete(handle);
      realClear(handle);
    }) as typeof clearTimeout;
    try {
      const controller = new AbortController();
      const pending = sleep(60_000, controller.signal);
      expect(live.size).toBe(1);
      controller.abort();
      expect(await pending).toBe(true);
      expect(live.size).toBe(0);
    } finally {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
    }
  });

  test("an abort in the middle of the stream ends it without more chunks", async () => {
    const controller = new AbortController();
    const binding = new StressBinding();
    const generator = binding.stream(request(control(step({ stream: { deltaChars: 5, deltaMs: 40, jitter: 0 }, text: { gen: "lorem", chars: 500 } })), [], StressModel.Mock), ROUTE, controller.signal);
    await generator.next();
    await generator.next();
    controller.abort();
    const rest: unknown[] = [];
    for await (const item of generator) rest.push(item);
    expect(rest).toEqual([]);
    expect(binding.stats.aborted).toBe(1);
  });
});

describe("the stress binding: scripts per session", () => {
  const twoSteps: StressScript = { steps: [{ stream: { deltaMs: 0 }, text: "first" }, { stream: { deltaMs: 0 }, text: "second" }], then: "stop", finalText: "end" };
  const toolTurn = (user: string) => request(control(twoSteps), []).messages.length === 1 ? [{ role: "assistant", content: null, tool_calls: [] }, { role: "tool", content: "r", tool_call_id: user }] : [];

  test("two sessions keep separate counters", async () => {
    const binding = new StressBinding();
    const a = { ...request(control(twoSteps, "a")), user: "session-a" } as ChatRequest;
    const b = { ...request(control(twoSteps, "b")), user: "session-b" } as ChatRequest;
    const withTool = (req: ChatRequest) => ({ ...req, messages: [...req.messages, ...toolTurn("x")] }) as ChatRequest;
    expect(textOf(await collect(binding, a))).toBe("first");
    expect(textOf(await collect(binding, withTool(a)))).toBe("second");
    expect(textOf(await collect(binding, b))).toBe("first");
  });

  test("the control line wins over the default script", async () => {
    const binding = new StressBinding({ defaultScript: "chat" });
    expect(textOf(await collect(binding, request(control(step({ stream: { deltaMs: 0 }, text: "mine" })))))).toBe("mine");
  });

  test("a message with no control line plays the default script option", async () => {
    const binding = new StressBinding({ scripts: { custom: step({ stream: { deltaMs: 0 }, text: "custom text" }) }, defaultScript: "custom" });
    expect(textOf(await collect(binding, request("hello")))).toBe("custom text");
  });

  test("the session metadata script is used when there is no control line", async () => {
    const req = { ...request("hello"), metadata: { stress_script: "thinking" } } as unknown as ChatRequest;
    const items = await collect(new StressBinding(), req);
    expect(deltas(items).some((d) => d.reasoning !== undefined)).toBe(true);
  });

  test("the same seed gives the same plan, another seed another", async () => {
    const script = (seed: number) => step({ seed, stream: { deltaMs: 0 }, text: { gen: "lorem", chars: 80 } });
    const run = async (seed: number) => textOf(await collect(new StressBinding(), request(control(script(seed)))));
    expect(await run(1)).toBe(await run(1));
    expect(await run(1)).not.toBe(await run(2));
  });
});

describe("the stress binding: stats file", () => {
  test("it counts calls, models, scripts, faults and streams", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stress-stats-"));
    dirs.push(dir);
    const file = join(dir, "sub", "stats.json");
    const binding = new StressBinding({ statsFile: file });
    await collect(binding, request(control(step({ stream: { deltaMs: 0 }, text: "ok" }))));
    await collect(binding, request(control(step({ fault: { kind: StressFaultKind.Http429 } })), [], StressModel.Mock));
    binding.flush();
    expect(existsSync(`${file}.tmp`)).toBe(false);
    const stats = JSON.parse(readFileSync(file, "utf8"));
    expect(stats).toMatchObject({
      calls: 2,
      byModel: { [StressModel.MockFast]: 1, [StressModel.Mock]: 1 },
      faults: { [StressFaultKind.Http429]: 1 },
      aborted: 0,
      maxConcurrentStreams: 1,
    });
    expect(stats.bytesStreamed).toBeGreaterThan(0);
  });
});

describe("the stress plugin", () => {
  async function mount(options: Record<string, unknown> = {}) {
    const kernel = await bootHarness({ plugins: [] });
    await kernel.mount({ id: "stress", module: "@agent-harness/plugin-providers/Stress", options });
    return kernel;
  }

  test("it registers its provider and models", async () => {
    const kernel = await mount();
    try {
      expect(kernel.root.providers.get("stress")).toBeDefined();
      for (const id of [StressModel.Scripted, StressModel.Mock, StressModel.MockFast, StressModel.MockSlow]) {
        expect(kernel.root.models.get(`stress:${id}`)).toBeDefined();
      }
    } finally {
      await kernel.dispose();
    }
  });

  test.each([
    { runningDelegates: 32 },
    { runningSubagents: 32 },
    { runningSubagents: 32, runningDelegates: 8 },
  ])("limits %j raises the stream and subagent caps", async (limits) => {
    const kernel = await mount({ limits: { modelStreams: 64, ...limits } });
    try {
      expect([maxModelStreams(), defaultRunningDelegates()]).toEqual([64, 32]);
    } finally {
      await kernel.dispose();
    }
  });

  test("no limits option leaves the defaults", async () => {
    const kernel = await mount();
    try {
      expect([maxModelStreams(), defaultRunningDelegates()]).toEqual([DEFAULT_MAX_MODEL_STREAMS, DEFAULT_MAX_RUNNING_DELEGATES]);
    } finally {
      await kernel.dispose();
    }
  });

  test("the limits env is the fallback when the option is absent", async () => {
    process.env.AGENT_HARNESS_STRESS_LIMITS = JSON.stringify({ modelStreams: 48 });
    try {
      const kernel = await mount();
      try {
        expect([maxModelStreams(), defaultRunningDelegates()]).toEqual([48, DEFAULT_MAX_RUNNING_DELEGATES]);
      } finally {
        await kernel.dispose();
      }
    } finally {
      delete process.env.AGENT_HARNESS_STRESS_LIMITS;
    }
  });

  test("an unknown option is refused", async () => {
    const kernel = await mount({ nope: 1 });
    try {
      expect(kernel.root.providers.get("stress")).toBeUndefined();
    } finally {
      await kernel.dispose();
    }
  });
});

describe("controlTail: the control line after a note block", () => {
  test.each([
    ["the first line", '@stress {"script":"chat"}\nhi', '@stress {"script":"chat"}\nhi'],
    ["after a note block", '<note name="project">\nYou work in x\n</note>\n@stress {"script":"orch"}\nhi', '@stress {"script":"orch"}\nhi'],
    ["no control line", "hello @stress in a line", undefined],
  ])("%s", (_name, text, expected) => {
    expect(controlTail(text)).toBe(expected);
  });
});
