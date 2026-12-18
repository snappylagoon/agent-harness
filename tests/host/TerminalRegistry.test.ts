import { afterEach, describe, expect, test } from "bun:test";

import { AiErrorCode, TERMINAL_MAX_INPUT_BYTES, TERMINAL_PAUSE_ABOVE, TerminalCwdSource, TerminalIntent, TerminalRestore, TerminalStatus } from "@agent-harness/core";
import { FakePtyDriver } from "@agent-harness/host/terminals/FakePtyDriver";
import { Ring } from "@agent-harness/host/terminals/Ring";
import { TerminalRegistry, terminalEnvironment } from "@agent-harness/host/terminals/Registry";
import type { TerminalCreate, TerminalRegistryOptions, TerminalStreamItem } from "@agent-harness/host/terminals/Registry";

// The registry over a scripted pty: the ring and its offsets, replay and gap, coalescing, flow control, limits, idempotency, the size owner,
// the input limit, and the end of a terminal (close, exit, dispose).

const SHELL = { id: "bash", kind: "bash", label: "bash", executable: "bash", args: ["-i"], interruptKillsChildren: false } as const;
const open: TerminalRegistry[] = [];

function make(options: Partial<TerminalRegistryOptions> = {}) {
  const driver = new FakePtyDriver();
  const registry = new TerminalRegistry({ driver, coalesceMs: 1, env: () => ({ PATH: "/bin", AGENT_HARNESS_TOKEN: "t", OPENAI_API_KEY: "k" }), ...options });
  open.push(registry);
  const create = (extra: Partial<TerminalCreate> = {}) => registry.create({ ownerId: "ann", shell: SHELL, cwd: "/w", cwdSource: TerminalCwdSource.Default, cols: 80, rows: 24, ...extra });
  return { driver, registry, create };
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((registry) => registry.disposeAll()));
});

test("host runtime references reach login terminals and still pass credential scrubbing", () => {
  const { driver, create } = make();
  create({ runtimeEnv: { CODEX_HOME: "selected-profile", PATH: "cli-installation", OPENAI_API_KEY: "secret" } });
  expect(driver.last.spec.env.CODEX_HOME).toBe("selected-profile");
  expect(driver.last.spec.env.PATH).toBe("cli-installation");
  expect(driver.last.spec.env.OPENAI_API_KEY).toBeUndefined();
  expect(driver.last.spec.env.AGENT_HARNESS_TOKEN).toBeUndefined();
});

const outputOf = (item: TerminalStreamItem) => item.event as { kind: string; dataB64: string; offset: number };
const text = (item: TerminalStreamItem): string => Buffer.from(outputOf(item).dataB64, "base64").toString("utf8");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The next `count` items of a stream; an error (not a hang) when they do not come. */
async function take(stream: AsyncGenerator<TerminalStreamItem, void, undefined>, count: number): Promise<TerminalStreamItem[]> {
  const got: TerminalStreamItem[] = [];
  while (got.length < count) {
    const next = await Promise.race([stream.next(), sleep(2000).then(() => "STALE" as const)]);
    if (next === "STALE" || next.done === true) {
      throw new Error(`STALE: ${got.length} of ${count} items`);
    }
    got.push(next.value);
  }
  return got;
}

describe("the ring", () => {
  test("offsets, a read from the middle of a chunk, and a gap when the start fell out", () => {
    const ring = new Ring(10);
    ring.append(Buffer.from("abcdef"));
    ring.append(Buffer.from("ghij"));
    expect(ring.head).toBe(10);
    expect(Buffer.concat(ring.read(3).chunks.map((chunk) => chunk.data)).toString()).toBe("defghij");
    ring.append(Buffer.from("klmn"));
    const read = ring.read(0);
    expect(read).toMatchObject({ gap: true, floor: 6, head: 14 });
    expect(Buffer.concat(read.chunks.map((chunk) => chunk.data)).toString()).toBe("ghijklmn");
    expect(ring.read(99).chunks).toEqual([]);
  });
});

describe("attach", () => {
  test("replays from an offset and goes live; a cursor is the offset after the event", async () => {
    const { driver, create, registry } = make();
    const { id } = create();
    driver.last.emit("hello ");
    await sleep(10);
    driver.last.emit("world");
    await sleep(10);
    const live = registry.attach(id, { after: 6 });
    const [replayed] = await take(live, 1);
    expect(text(replayed!)).toBe("world");
    expect(replayed!.cursor).toBe("11");
    driver.last.emit("!");
    const [more] = await take(live, 1);
    expect(outputOf(more!)).toMatchObject({ kind: "output", offset: 11 });
    expect(more!.cursor).toBe("12");
  });

  test("output within one coalescing window is one event", async () => {
    const { driver, create, registry } = make({ coalesceMs: 30 });
    const { id } = create();
    const live = registry.attach(id, {});
    driver.last.emit("a");
    driver.last.emit("b");
    driver.last.emit("c");
    const [one] = await take(live, 1);
    expect(text(one!)).toBe("abc");
  });

  test("an older cursor than the ring is a gap, and the kept screen follows with restore tail", async () => {
    const { driver, create, registry } = make({ ringBytes: 8 });
    const { id } = create();
    driver.last.emit("0123456789");
    driver.last.emit("abcdefgh");
    await sleep(10);
    const none = await take(registry.attach(id, { after: 0 }), 1);
    expect(none[0]!.event).toMatchObject({ kind: "gap", floor: 10, head: 18 });
    const tail = await take(registry.attach(id, { after: 0, restore: TerminalRestore.Tail }), 2);
    expect(tail[0]!.event).toMatchObject({ kind: "gap" });
    expect(text(tail[1]!)).toBe("abcdefgh");
  });

  test("an exited terminal replays its last screen and ends with the exit event", async () => {
    const { driver, create, registry } = make();
    const { id } = create();
    driver.last.emit("bye");
    driver.last.end(7);
    expect(registry.get(id)).toMatchObject({ status: TerminalStatus.Exited, exitCode: 7, pid: null });
    const items = await take(registry.attach(id, {}), 2);
    expect(text(items[0]!)).toBe("bye");
    expect(items[1]).toMatchObject({ end: true, event: { kind: "exit", exitCode: 7 } });
  });
});

describe("flow control", () => {
  const flood = (driver: FakePtyDriver, chars: number) => driver.last.emit("x".repeat(chars));

  test("the pty is paused above 100000 unacked characters and resumed below 5000", async () => {
    const { driver, create, registry } = make();
    const { id } = create();
    const live = registry.attach(id, {});
    flood(driver, TERMINAL_PAUSE_ABOVE + 10);
    await take(live, 3);
    expect(driver.last.isPaused).toBe(true);
    registry.ack(id, 60_000);
    expect(driver.last.isPaused).toBe(true);
    registry.ack(id, 40_000);
    expect(driver.last.isPaused).toBe(false);
  });

  test("a paused pty holds the output and delivers it at resume", async () => {
    const { driver, create, registry } = make();
    const { id } = create();
    const live = registry.attach(id, {});
    flood(driver, TERMINAL_PAUSE_ABOVE + 10);
    await take(live, 3);
    driver.last.emit("later");
    await sleep(10);
    registry.ack(id, TERMINAL_PAUSE_ABOVE + 10);
    const [item] = await take(live, 1);
    expect(text(item!)).toBe("later");
  });

  test("nobody acking: the stall timer resumes the pty and the reader lagged", async () => {
    const { driver, create, registry } = make({ stallMs: 30 });
    const { id } = create();
    const live = registry.attach(id, {});
    flood(driver, TERMINAL_PAUSE_ABOVE + 10);
    await take(live, 3);
    await sleep(80);
    expect(driver.last.isPaused).toBe(false);
    const [item] = await take(live, 1);
    expect(item).toMatchObject({ lagged: true });
  });

  test("a reader that detaches while paused releases the pty", async () => {
    const { driver, create, registry } = make();
    const { id } = create();
    const live = registry.attach(id, {});
    flood(driver, TERMINAL_PAUSE_ABOVE + 10);
    await take(live, 3);
    await live.return(undefined);
    expect(driver.last.isPaused).toBe(false);
  });
});

describe("terminals", () => {
  test("the limits are 8 per chat and 16 in all", () => {
    const { create } = make();
    for (let i = 0; i < 8; i++) {
      create({ sessionId: "s1" });
    }
    expect(() => create({ sessionId: "s1" })).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalLimitReached }));
    create({ sessionId: "s2" });
    for (let i = 0; i < 7; i++) {
      create({ sessionId: `x${i}` });
    }
    expect(() => create({ sessionId: "s3" })).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalLimitReached }));
  });

  test("the same idempotency key answers the terminal it made, and only for its opener", () => {
    const { driver, create, registry } = make();
    const first = create({ idempotencyKey: "k" });
    expect(create({ idempotencyKey: "k" }).id).toBe(first.id);
    expect(registry.create({ ownerId: "bob", shell: SHELL, cwd: "/w", cwdSource: TerminalCwdSource.Default, cols: 80, rows: 24, idempotencyKey: "k" }).id).not.toBe(first.id);
    expect(driver.spawned).toHaveLength(2);
  });

  test("a terminal starts without the engine token and the provider keys, with TERM set", () => {
    const { driver, create } = make();
    create();
    expect(driver.last.spec.env).toMatchObject({ PATH: "/bin", TERM: "xterm-256color" });
    expect(Object.keys(driver.last.spec.env)).not.toContain("AGENT_HARNESS_TOKEN");
    expect(Object.keys(terminalEnvironment({ OPENAI_API_KEY: "k", HOME: "/h" }))).toEqual(["HOME", "TERM", "COLORTERM"]);
  });

  test("a resize reaches an attached client as a resized event, after the output written before it", async () => {
    const { driver, create, registry } = make({ coalesceMs: 50 });
    const { id } = create();
    const live = registry.attach(id, {});
    driver.last.emit("before");
    registry.resize(id, "ann", 100, 30, TerminalIntent.Claim);
    driver.last.emit("after");
    const items = await take(live, 3);
    expect(items.map((item) => (item.event as { kind: string }).kind)).toEqual(["output", "resized", "output"]);
    expect(items[1]!.event).toMatchObject({ cols: 100, rows: 30 });
  });

  test("one client owns the size: update from another is ignored until it claims", () => {
    const { driver, create, registry } = make();
    const { id } = create();
    expect(registry.resize(id, "ann", 100, 30, TerminalIntent.Update)).toEqual({ cols: 100, rows: 30, owner: true });
    expect(registry.resize(id, "bob", 50, 10, TerminalIntent.Update)).toEqual({ cols: 100, rows: 30, owner: false });
    expect(registry.resize(id, "bob", 50, 10, TerminalIntent.Claim)).toEqual({ cols: 50, rows: 10, owner: true });
    expect(driver.last.resizes).toEqual([{ cols: 100, rows: 30 }, { cols: 50, rows: 10 }]);
  });

  test("input is written, a lone Ctrl-C is an interrupt, and too much is refused", () => {
    const { driver, create, registry } = make();
    const { id } = create();
    expect(registry.input(id, Buffer.from("ls\r"))).toBe(3);
    registry.input(id, Buffer.from([3]));
    expect(driver.last.typed).toBe("ls\r\x03");
    expect(driver.last.interrupts).toBe(1);
    expect(() => registry.input(id, new Uint8Array(TERMINAL_MAX_INPUT_BYTES + 1))).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalInputTooLarge }));
  });

  test("close kills the tree, forgets the terminal and ends its readers; dispose does it for all with a notice", async () => {
    const { driver, create, registry } = make();
    const a = create();
    create();
    const live = registry.attach(a.id, {});
    await registry.close(a.id);
    expect(driver.spawned[0]!.killed).toBe(1);
    expect(() => registry.get(a.id)).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalNotFound }));
    expect((await live.next()).done).toBe(true);
    const second = registry.attach(registry.list()[0]!.id, {});
    await registry.disposeAll("stopping");
    expect(driver.spawned[1]!.killed).toBe(1);
    expect(registry.size).toBe(0);
    expect(text((await second.next()).value as TerminalStreamItem)).toContain("[stopping]");
  });

  test("watch: the current terminals first, then created, updated and closed", async () => {
    const { driver, create, registry } = make();
    const first = create();
    const watching = registry.watch({});
    const seen: string[] = [];
    const reader = (async () => {
      for await (const item of watching) {
        seen.push(`${(item.event as { change: string }).change}`);
        if (seen.length === 4) {
          return;
        }
      }
    })();
    await sleep(10);
    create();
    driver.spawned[0]!.end(0);
    await registry.close(first.id);
    await Promise.race([reader, sleep(2000)]);
    expect(seen).toEqual(["created", "created", "updated", "closed"]);
  });
});
