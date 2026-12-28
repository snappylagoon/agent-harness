import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

import { CliHarness } from "@agent-harness/agent/harness/cli/Harness";
import type { IAiCliBinding } from "@agent-harness/agent/harness/cli/Harness";
import type { AiCliEvent } from "@agent-harness/agent/harness/cli/Events";
import { AiCliInputError, CliInput, CliInputPhase } from "@agent-harness/agent/harness/cli/Input";
import { runProcess } from "@agent-harness/agent/harness/cli/Process";
import type { AiCliExit, AiCliInput } from "@agent-harness/agent/harness/cli/Process";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { agentContext, user } from "./EngineSupport";
import { servicesOf } from "./harnessSupport";

const CHILD = join(import.meta.dir, "fixtures", "CliStdinChild.ts");
const TEMP = mkdtempSync(join(tmpdir(), "agha-cli-stdin-"));
const ENV: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
);

afterAll(() => {
  try {
    rmSync(TEMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // Windows can hold a temp file for a moment after the child exits; it is not under test.
  }
});

type Row = {
  readonly type?: string;
  readonly pid?: number;
  readonly index?: number;
  readonly frame?: string;
  readonly count?: number;
  readonly length?: number;
  readonly head?: string;
  readonly tail?: string;
  readonly text?: string;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const argvOf = (mode: string, ...args: readonly (string | number)[]): string[] => [process.execPath, CHILD, mode, ...args.map(String)];

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function untilGone(pid: number, step: string): Promise<void> {
  const ends = Date.now() + 10_000;
  while (alive(pid)) {
    if (Date.now() > ends) {
      throw new Error(`STALE: ${step}`);
    }
    await sleep(25);
  }
}

const epipe = (): Error => Object.assign(new Error("broken pipe"), { code: "EPIPE" });

describe("CliInput over a scripted Writable", () => {
  test("waits for the write callback and drain before the next frame", async () => {
    const written: string[] = [];
    const callbacks: (() => void)[] = [];
    const stream = new Writable({
      highWaterMark: 4,
      write(chunk, _encoding, done) {
        written.push(String(chunk));
        callbacks.push(done);
      },
    });
    const input = new CliInput(stream);
    const resolved: number[] = [];
    const first = input.write("aaaa").then(() => resolved.push(1));
    const second = input.write("bbbb").then(() => resolved.push(2));
    await sleep(20);
    expect(written).toEqual(["aaaa\n"]);
    expect(resolved).toEqual([]);
    callbacks.shift()?.();
    await sleep(20);
    expect(written).toEqual(["aaaa\n", "bbbb\n"]);
    expect(resolved).toEqual([1]);
    callbacks.shift()?.();
    await Promise.all([first, second]);
    expect(resolved).toEqual([1, 2]);
    await input.end();
    expect(input.phase).toBe(CliInputPhase.Ended);
    expect(input.failure).toBeNull();
  });

  test("rejects an invalid frame without disturbing the stream", async () => {
    const written: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        written.push(String(chunk));
        done();
      },
    });
    const input = new CliInput(stream);
    await expect(input.write("one\ntwo")).rejects.toMatchObject({ kind: "invalid_frame" });
    await expect(input.write("one\rtwo")).rejects.toMatchObject({ kind: "invalid_frame" });
    await input.write("ok");
    await input.end();
    expect(written).toEqual(["ok\n"]);
    expect(input.failure).toBeNull();
  });

  test.each([
    [
      "a write callback error",
      (stream: Writable) =>
        new Writable({
          highWaterMark: 4,
          write(_chunk, _encoding, done) {
            done(epipe());
          },
        }),
      (stream: Writable) => stream,
    ],
    [
      "a stream error event",
      (_stream: Writable) =>
        new Writable({
          highWaterMark: 4,
          write(_chunk, _encoding, _done) {
            // The stream is destroyed by the test instead.
          },
        }),
      (stream: Writable) => {
        setTimeout(() => stream.destroy(epipe()), 10);
        return stream;
      },
    ],
  ])("rejects pending, queued and later frames on %s", async (_label, make, arm) => {
    const input = new CliInput(arm(make(new Writable())));
    const outcomes = [input.write("aaaa").then(() => "ok", (error: AiCliInputError) => error), input.write("bbbb").then(() => "ok", (error: AiCliInputError) => error)];
    const [first, second] = await Promise.all(outcomes);
    expect(first).toMatchObject({ kind: "broken", code: "EPIPE" });
    expect(second).toMatchObject({ kind: "broken", code: "EPIPE" });
    await expect(input.write("later")).rejects.toMatchObject({ kind: "broken", code: "EPIPE" });
    await expect(input.end()).resolves.toBeUndefined();
    expect(input.phase).toBe(CliInputPhase.Broken);
    expect(input.failure).toMatchObject({ kind: "broken", code: "EPIPE" });
  });

  test("abort rejects pending writes and resolves end once", async () => {
    const stream = new Writable({
      highWaterMark: 4,
      write() {
        // Never completes: the transport must settle the writers itself.
      },
    });
    const input = new CliInput(stream);
    const outcomes = [
      input.write("aaaa").then(() => "ok", (error: AiCliInputError) => error.kind),
      input.write("bbbb").then(() => "ok", (error: AiCliInputError) => error.kind),
    ];
    await sleep(10);
    input.abort();
    expect(await Promise.all(outcomes)).toEqual(["aborted", "aborted"]);
    await expect(input.write("later")).rejects.toMatchObject({ kind: "aborted" });
    await expect(input.end()).resolves.toBeUndefined();
    expect(input.phase).toBe(CliInputPhase.Aborted);
    expect(input.failure).toMatchObject({ kind: "aborted" });
  });

  test("dispose rejects accepted frames that were not flushed before the process ended", async () => {
    const stream = new Writable({
      highWaterMark: 4,
      write() {
        // Never completes: the ending transport must not leave the writers pending.
      },
    });
    const input = new CliInput(stream);
    const outcomes = [
      input.write("aaaa").then(() => "ok", (error: AiCliInputError) => error.kind),
      input.write("bbbb").then(() => "ok", (error: AiCliInputError) => error.kind),
    ];
    const ending = input.end();
    await sleep(10);
    input.dispose();
    expect(await Promise.all(outcomes)).toEqual(["broken", "broken"]);
    await expect(ending).resolves.toBeUndefined();
    expect(input.phase).toBe(CliInputPhase.Broken);
    expect(input.failure).toMatchObject({ kind: "broken" });
  });

  test("a stream that closes while ending rejects frames that were not flushed", async () => {
    const stream = new Writable({
      highWaterMark: 4,
      write() {
        // Never completes: the close must settle the writers.
      },
    });
    const input = new CliInput(stream);
    const outcomes = [
      input.write("aaaa").then(() => "ok", (error: AiCliInputError) => error.kind),
      input.write("bbbb").then(() => "ok", (error: AiCliInputError) => error.kind),
    ];
    const ending = input.end();
    await sleep(10);
    stream.destroy();
    expect(await Promise.all(outcomes)).toEqual(["broken", "broken"]);
    await expect(ending).resolves.toBeUndefined();
    expect(input.phase).toBe(CliInputPhase.Broken);
    expect(input.failure).toMatchObject({ kind: "broken" });
  });
});

describe("runProcess writable stdin with a scripted child", () => {
  test("the writable path is opt-in and rejects contradictory or malformed input", async () => {
    await expect(
      runProcess(argvOf("echo"), { cwd: TEMP, env: ENV, stdin: "one", input: { initial: [] } }).next(),
    ).rejects.toThrow("stdin or input, not both");
    await expect(
      runProcess(argvOf("echo"), { cwd: TEMP, env: ENV, input: { initial: ["bad\nframe"] } }).next(),
    ).rejects.toMatchObject({ kind: "invalid_frame" });
  });

  test("one-shot string stdin is still written whole and closed at once", async () => {
    const rows: Row[] = [];
    let exit: AiCliExit | null = null;
    for await (const item of runProcess(argvOf("whole", 2), {
      cwd: TEMP,
      env: ENV,
      stdin: "one-shot prompt\nline two",
      deadline: 8,
    })) {
      if (typeof item === "string") rows.push(JSON.parse(item) as Row);
      else exit = item;
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "whole", text: "one-shot prompt\nline two" });
    expect(exit).toMatchObject({ code: 0, stderr: "", timedOut: false });
  });

  test("closes stdin on terminal output and waits for EOF before the process exits", async () => {
    let input: AiCliInput | null = null;
    const rows: Row[] = [];
    let exit: AiCliExit | null = null;
    for await (const item of runProcess(argvOf("echo", 2), {
      cwd: TEMP,
      env: ENV,
      deadline: 8,
      input: {
        initial: ["alpha"],
        open: (handle) => {
          input = handle;
        },
      },
    })) {
      if (typeof item === "string") {
        const row = JSON.parse(item) as Row;
        rows.push(row);
        if (row.type === "frame") {
          expect(exit).toBeNull();
          expect(input).not.toBeNull();
          const handle = input as unknown as AiCliInput;
          const closing = handle.end();
          expect(handle.end()).toBe(closing);
          await closing;
          await expect(handle.write("late")).rejects.toMatchObject({ kind: "ended" });
        }
      } else {
        exit = item;
      }
    }
    expect(rows.map((row) => row.type)).toEqual(["frame", "eof"]);
    expect(rows[0]).toMatchObject({ index: 0, frame: "alpha" });
    expect(rows[1]).toMatchObject({ count: 1 });
    expect(exit).toMatchObject({ code: 0, stderr: "", timedOut: false });
    expect(input).not.toBeNull();
    expect((input as unknown as AiCliInput).phase).toBe(CliInputPhase.Ended);
    expect((input as unknown as AiCliInput).failure).toBeNull();
  });

  test("serializes concurrent frames in call order and reassembles split output", async () => {
    let input: AiCliInput | null = null;
    const rows: Row[] = [];
    let exit: AiCliExit | null = null;
    const frames = Array.from({ length: 12 }, (_, index) => `frame-${index}`);
    const invalidKinds: string[] = [];
    const writes: Promise<unknown>[] = [];
    for await (const item of runProcess(argvOf("echo", 1), {
      cwd: TEMP,
      env: ENV,
      deadline: 8,
      input: {
        initial: [frames[0] as string],
        open: (handle) => {
          input = handle;
          writes.push(
            handle.write("bad\nframe").catch((error: AiCliInputError) => {
              invalidKinds.push(error.kind);
            }),
          );
          for (const frame of frames.slice(1)) {
            writes.push(handle.write(frame));
          }
          writes.push(handle.end());
        },
      },
    })) {
      if (typeof item === "string") rows.push(JSON.parse(item) as Row);
      else exit = item;
    }
    await Promise.all(writes);
    expect(invalidKinds).toEqual(["invalid_frame"]);
    expect(rows.filter((row) => row.type === "frame").map((row) => row.frame)).toEqual(frames);
    expect(rows.at(-1)).toMatchObject({ type: "eof", count: frames.length });
    expect(exit).toMatchObject({ code: 0, stderr: "", timedOut: false });
    expect(input).not.toBeNull();
    expect((input as unknown as AiCliInput).phase).toBe(CliInputPhase.Ended);
    expect((input as unknown as AiCliInput).failure).toBeNull();
  });

  test("applies backpressure without losing or reordering frames", async () => {
    let input: AiCliInput | null = null;
    let writes: Promise<void>[] = [];
    let settled = 0;
    let earlyResolved = -1;
    const frames = Array.from({ length: 32 }, (_, index) => `f${String(index).padStart(2, "0")}-${"x".repeat(64 * 1024)}`);
    const rows: Row[] = [];
    let exit: AiCliExit | null = null;
    for await (const item of runProcess(argvOf("index", 0, 300), {
      cwd: TEMP,
      env: ENV,
      deadline: 12,
      input: {
        open: (handle) => {
          input = handle;
        },
      },
    })) {
      if (typeof item === "string") {
        const row = JSON.parse(item) as Row;
        rows.push(row);
        if (row.type === "ready") {
          const handle = input as unknown as AiCliInput;
          writes = frames.map((frame) =>
            handle.write(frame).then(() => {
              settled += 1;
            }),
          );
          setTimeout(() => {
            earlyResolved = settled;
          }, 60);
        }
        if (row.type === "frame" && row.index === frames.length - 1) {
          const handle = input as unknown as AiCliInput;
          void Promise.all(writes).then(() => handle.end());
        }
      } else {
        exit = item;
      }
    }
    const received = rows.filter((row) => row.type === "frame");
    expect(earlyResolved).toBeLessThan(frames.length);
    expect(settled).toBe(frames.length);
    expect(received.map((row) => row.index)).toEqual([...frames.keys()]);
    expect(received.map((row) => row.length)).toEqual(frames.map((frame) => frame.length));
    expect(received[0]).toMatchObject({ head: "f00-", tail: "xxxx" });
    expect(received.at(-1)).toMatchObject({ head: "f31-", tail: "xxxx" });
    expect(rows.at(-1)).toMatchObject({ type: "eof", count: frames.length });
    expect(exit).toMatchObject({ code: 0, stderr: "", timedOut: false });
    expect((input as unknown as AiCliInput).phase).toBe(CliInputPhase.Ended);
    expect((input as unknown as AiCliInput).failure).toBeNull();
  }, 20_000);

  test("abort cancels the child, rejects later writes and settles end", async () => {
    const abort = new AbortController();
    let input: AiCliInput | null = null;
    const rows: Row[] = [];
    let exit: AiCliExit | null = null;
    for await (const item of runProcess(argvOf("hang", 1), {
      cwd: TEMP,
      env: ENV,
      signal: abort.signal,
      deadline: 20,
      input: {
        initial: ["live"],
        open: (handle) => {
          input = handle;
        },
      },
    })) {
      if (typeof item === "string") {
        const row = JSON.parse(item) as Row;
        rows.push(row);
        if (row.type === "frame") {
          expect(typeof row.pid).toBe("number");
          expect(alive(row.pid as number)).toBe(true);
          abort.abort();
        }
      } else {
        exit = item;
      }
    }
    const live = input as unknown as AiCliInput;
    expect(exit).toBeNull();
    expect(live).not.toBeNull();
    expect(live.phase).toBe(CliInputPhase.Aborted);
    expect(live.failure).toMatchObject({ kind: "aborted" });
    await expect(live.write("after-abort")).rejects.toMatchObject({ kind: "aborted" });
    await expect(live.end()).resolves.toBeUndefined();
    expect(rows[0]).toMatchObject({ type: "frame", index: 0, frame: "live" });
    await untilGone(rows[0]?.pid as number, "the aborted child is reaped");
  }, 20_000);

  test("a child that ignores EOF is stopped at the deadline", async () => {
    let input: AiCliInput | null = null;
    const rows: Row[] = [];
    let exit: AiCliExit | null = null;
    const started = Date.now();
    for await (const item of runProcess(argvOf("hang", 1), {
      cwd: TEMP,
      env: ENV,
      deadline: 0.4,
      input: {
        initial: ["stay"],
        open: (handle) => {
          input = handle;
        },
      },
    })) {
      if (typeof item === "string") {
        const row = JSON.parse(item) as Row;
        rows.push(row);
        if (row.type === "frame") {
          await (input as unknown as AiCliInput).end();
        }
        if (row.type === "eof") {
          expect(alive(row.pid as number)).toBe(true);
        }
      } else {
        exit = item;
      }
    }
    expect(rows.map((row) => row.type)).toEqual(["frame", "eof"]);
    expect(exit).toMatchObject({ code: null, stderr: "", timedOut: true });
    expect((input as unknown as AiCliInput).phase).toBe(CliInputPhase.Ended);
    expect((input as unknown as AiCliInput).failure).toBeNull();
    await untilGone(rows[0]?.pid as number, "the hung child is reaped");
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);

  test("writes after the child closes stdin are rejected as broken and end settles", async () => {
    let input: AiCliInput | null = null;
    const rows: Row[] = [];
    let exit: AiCliExit | null = null;
    for await (const item of runProcess(argvOf("exit"), {
      cwd: TEMP,
      env: ENV,
      deadline: 8,
      input: {
        initial: ["x"],
        open: (handle) => {
          input = handle;
        },
      },
    })) {
      if (typeof item === "string") rows.push(JSON.parse(item) as Row);
      else exit = item;
    }
    expect(rows).toEqual([]);
    expect(exit).toMatchObject({ code: 3, stderr: "", timedOut: false });
    const live = input as unknown as AiCliInput;
    expect(live).not.toBeNull();
    await expect(live.write("after-exit")).rejects.toMatchObject({ kind: "broken" });
    await expect(live.end()).resolves.toBeUndefined();
    expect(live.phase).toBe(CliInputPhase.Broken);
    expect(live.failure).toMatchObject({ kind: "broken" });
    expect(typeof live.failure?.code).toBe("string");
  });
});

describe("CliHarness opt-in writable stdin", () => {
  const fixtureBinding = (options: { readonly streaming: boolean }): IAiCliBinding => {
    const binding: IAiCliBinding = {
      name: "fixture",
      executable: "unused",
      minimumVersion: null,
      imageInput: "none",
      versionArgv: null,
      versionEnv: {},
      server: "fixture",
      callIdKey: "fixture/toolUseId",
      cliTool: (tool) => tool,
      plain: (tool) => tool,
      argv: () => [],
      route: () => ({ code: "cli_route_unsupported", message: "the fixture has no route" }),
      hostEnv: () => ({}),
      hostArgv: () => [],
      skillsHome: (scratch) => join(scratch, "skills"),
      skillsArgv: () => [],
      prompt: () => "PROMPT FROM BINDING",
      parse: (line): AiCliEvent[] => {
        const row = JSON.parse(line) as { type?: string; text?: string };
        if (row.type === "result") {
          return [
            {
              type: "result",
              isError: false,
              kind: "success",
              text: row.text ?? "",
              turns: 1,
              costUsd: 0,
              sessionId: "fixture-session",
            },
          ];
        }
        return [{ type: "unrecognised", line, why: "fixture" }];
      },
    };
    if (options.streaming) {
      binding.inputFrames = (_context, _step, prompt) => [JSON.stringify({ type: "prompt", text: prompt })];
    }
    return binding;
  };

  async function runFixture(
    binding: IAiCliBinding,
    mode: string,
    record: string,
  ): Promise<{ harness: CliHarness; signals: AiHarnessSignal[] }> {
    const stateDir = mkdtempSync(join(TEMP, "state-"));
    const harness = new CliHarness(binding, {
      cwd: TEMP,
      command: argvOf(mode, 1, 0, record),
      env: ENV,
      deadline: 5,
      stateDir,
    });
    const step = await servicesOf();
    const context = agentContext([user("u1", "hello")], { turnLength: 1 });
    const signals: AiHarnessSignal[] = [];
    try {
      for await (const signal of harness.signals(context, step)) signals.push(signal);
    } finally {
      harness.stop();
      rmSync(stateDir, { recursive: true, force: true });
    }
    return { harness, signals };
  }

  test("a streaming binding sends the encoded prompt once and stdin closes on the verified result", async () => {
    const record = join(TEMP, "streaming-frames.txt");
    const { harness, signals } = await runFixture(fixtureBinding({ streaming: true }), "cli", record);
    expect(readFileSync(record, "utf-8")).toBe(JSON.stringify({ type: "prompt", text: "PROMPT FROM BINDING" }));
    expect(harness.unrecognised.some((line) => line.includes("after-eof"))).toBe(true);
    expect(signals.at(-1)).toMatchObject({ signal: "harness_end", status: AiTurnOutcome.Completed });
  }, 15_000);

  test("a binding without the opt-in contract keeps the one-shot string stdin path", async () => {
    const record = join(TEMP, "oneshot-prompt.txt");
    const { harness, signals } = await runFixture(fixtureBinding({ streaming: false }), "cli-whole", record);
    expect(readFileSync(record, "utf-8")).toBe("PROMPT FROM BINDING");
    expect(harness.unrecognised).toEqual([]);
    expect(signals.at(-1)).toMatchObject({ signal: "harness_end", status: AiTurnOutcome.Completed });
  }, 15_000);
});
