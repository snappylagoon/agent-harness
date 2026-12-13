import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { describe, expect, test } from "bun:test";

import { EXIT_ON_STDIN_CLOSE_ENV, HEALTH_PATH, LAUNCH_TOKEN_ENV, SHUTDOWN_PATH, SIDECAR_TRANSITIONS, SidecarEvent, SidecarManager, SidecarPhase, nextSidecarPhase, parseListening, randomLaunchToken } from "@agent-harness/app/sidecar/Manager";
import type { FetchLike, SidecarStatus, SpawnSpec, SpawnedProcess, Spawner } from "@agent-harness/app/sidecar/Manager";

// The manager against a fake spawner: no process, no Tauri, no clock (the sleep is a no-op and every timeout is tiny).

const URL_OK = "http://127.0.0.1:50123";
const listening = (url = URL_OK) => JSON.stringify({ event: "listening", port: 50123, url });

type Exit = { code: number | null; signal: number | null };

// Like the Tauri adapter, it replays what happened before a listener attached (the contract of `Spawner`).
class Replay<T extends unknown[]> {
  private history: T[] = [];
  private listeners: ((...args: T) => void)[] = [];
  emit = (...args: T) => {
    this.history.push(args);
    this.listeners.forEach((listener) => listener(...args));
  };
  listen = (listener: (...args: T) => void) => {
    this.listeners.push(listener);
    this.history.forEach((args) => listener(...args));
  };
}

class FakeChild implements SpawnedProcess {
  private readonly lines = new Replay<["stdout" | "stderr", string]>();
  private readonly exits = new Replay<[Exit]>();
  private readonly errors = new Replay<[string]>();
  killed = 0;
  alive = true;
  onLine = this.lines.listen;
  onExit = this.exits.listen;
  onError = this.errors.listen;
  kill = async () => {
    this.killed += 1;
    this.exit(null, 9);
  };
  say = (line: string, stream: "stdout" | "stderr" = "stdout") => this.lines.emit(stream, line);
  fail = (message: string) => this.errors.emit(message);
  exit = (code: number | null, signal: number | null = null) => {
    this.alive = false;
    this.exits.emit({ code, signal });
  };
}

class FakeSpawner implements Spawner {
  child = new FakeChild();
  /** The children later spawns return, in order (a restart spawns a second one while the first is still being stopped). */
  queue: FakeChild[] = [];
  specs: SpawnSpec[] = [];
  /** What the child does as soon as it is spawned. */
  onSpawn: (child: FakeChild) => void = (child) => child.say(listening());
  /** When set, `spawn` waits for it before it resolves (a slow spawn). */
  hold: Promise<void> | null = null;
  async spawn(spec: SpawnSpec): Promise<SpawnedProcess> {
    this.specs.push(spec);
    await this.hold;
    this.child = this.queue.shift() ?? this.child;
    queueMicrotask(() => this.onSpawn(this.child));
    return this.child;
  }
}

type Request = { url: string; method: string; auth: string | undefined };

function setup(options: { health?: (attempt: number) => boolean | "throw"; onShutdown?: (child: FakeChild) => void; tokens?: boolean; swapPending?: () => boolean; restartListenTimeoutMs?: number } = {}) {
  const spawner = new FakeSpawner();
  let tokenCount = 0;
  const requests: Request[] = [];
  let attempts = 0;
  const fetcher: FetchLike = async (url, init) => {
    requests.push({ url, method: init?.method ?? "GET", auth: init?.headers?.["Authorization"] });
    if (url.endsWith(SHUTDOWN_PATH)) {
      options.onShutdown?.(spawner.child);
      return { ok: true, status: 200 };
    }
    attempts += 1;
    const verdict = options.health?.(attempts) ?? true;
    if (verdict === "throw") {
      throw new Error("connection refused");
    }
    return { ok: verdict, status: verdict ? 200 : 503 };
  };
  const manager = new SidecarManager({
    spawner,
    fetch: fetcher,
    makeToken: options.tokens === true ? () => `agha_launch_${(tokenCount += 1)}` : () => "agha_launch_test",
    ...(options.swapPending === undefined ? {} : { swapPending: options.swapPending }),
    ...(options.restartListenTimeoutMs === undefined ? {} : { restartListenTimeoutMs: options.restartListenTimeoutMs }),
    env: { AGENT_HARNESS_PLUGINS: "p.yaml" },
    listenTimeoutMs: 50,
    healthTimeoutMs: 50,
    healthIntervalMs: 1,
    stopGraceMs: 20,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
  });
  const phases: string[] = [];
  manager.onStatus((status: SidecarStatus) => phases.push(status.phase === "starting" ? `starting:${status.step}` : status.phase));
  return { spawner, manager, requests, phases };
}

describe("parseListening", () => {
  test.each([
    [listening(), URL_OK],
    ["starting up", null],
    ["{not json", null],
    [JSON.stringify({ event: "other", url: URL_OK }), null],
    [listening("http://example.com:80"), null],
    [listening("http://127.0.0.1.evil.example:50123"), null],
    [listening("https://127.0.0.1:50123"), null],
    [listening("http://0.0.0.0:50123"), null],
  ])("%s", (line, url) => {
    expect(parseListening(line)).toBe(url);
  });
});

describe("randomLaunchToken", () => {
  test("has the launch prefix, 64 hex characters, and differs per call", () => {
    const token = randomLaunchToken();
    expect(token).toMatch(/^agha_launch_[0-9a-f]{64}$/);
    expect(randomLaunchToken()).not.toBe(token);
  });
});

describe("SidecarManager.start", () => {
  test("spawns with the token in the environment, waits for the listening line and the health check, then is ready", async () => {
    const { manager, spawner, requests, phases } = setup({ health: (attempt) => attempt >= 3 });
    const endpoint = await manager.start();
    expect(endpoint).toEqual({ url: URL_OK, token: "agha_launch_test" });
    expect(spawner.specs[0]!.env).toEqual({ AGENT_HARNESS_PLUGINS: "p.yaml", [EXIT_ON_STDIN_CLOSE_ENV]: "1", [LAUNCH_TOKEN_ENV]: "agha_launch_test" });
    expect(requests.map((request) => request.url)).toEqual([`${URL_OK}${HEALTH_PATH}`, `${URL_OK}${HEALTH_PATH}`, `${URL_OK}${HEALTH_PATH}`]);
    expect(phases).toEqual(["starting:spawn", "starting:listening", "starting:health", "ready"]);
    expect(manager.status).toEqual({ phase: "ready", url: URL_OK });
  });

  test.each([
    ["it exits before it listens", (child: FakeChild) => child.exit(1), /exited \(code 1/],
    ["it never prints the listening line", () => undefined, /did not report where it listens within 50 ms/],
    ["it reports a non-loopback address", (child: FakeChild) => child.say(listening("http://192.168.1.5:80")), /did not report where it listens/],
    ["the spawn itself fails", (child: FakeChild) => child.fail("no such file"), /failed to start: no such file/],
  ])("fails when %s, keeps the output it saw, and leaves nothing running", async (_name, behave, reason) => {
    const { manager, spawner } = setup();
    spawner.onSpawn = (child) => {
      child.say("warming up");
      child.say("a warning", "stderr");
      behave(child);
    };
    const failure = await manager.start().then(
      () => null,
      (error: Error & { log?: readonly string[] }) => error,
    );
    expect(failure?.message).toMatch(reason);
    expect(failure?.log).toEqual(["stdout: warming up", "stderr: a warning", ...(failure?.log?.slice(2) ?? [])]);
    expect(manager.status.phase).toBe("failed");
    expect(spawner.child.killed).toBeLessThanOrEqual(1);
  });

  test("fails, and kills the child, when /healthz never answers", async () => {
    const { manager, spawner } = setup({ health: () => "throw" });
    await expect(manager.start()).rejects.toThrow(/did not answer \/healthz within 50 ms/);
    expect(spawner.child.killed).toBe(1);
  });

  test("a second start while running is refused", async () => {
    const { manager } = setup();
    await manager.start();
    await expect(manager.start()).rejects.toThrow(/cannot start while ready/);
  });
});

describe("SidecarManager.stop", () => {
  test("asks politely with the token, and does not kill a child that exits by itself", async () => {
    const { manager, spawner, requests } = setup({ onShutdown: (child) => child.exit(0) });
    await manager.start();
    await manager.stop();
    expect(requests.at(-1)).toEqual({ url: `${URL_OK}${SHUTDOWN_PATH}`, method: "POST", auth: "Bearer agha_launch_test" });
    expect(spawner.child.killed).toBe(0);
    expect(manager.status.phase).toBe("stopped");
  });

  test("kills a child that ignores the request after the grace period", async () => {
    const { manager, spawner } = setup();
    await manager.start();
    await manager.stop();
    expect(spawner.child.killed).toBe(1);
    expect(manager.status.phase).toBe("stopped");
  });

  test("stopping twice, or before starting, is harmless", async () => {
    const { manager } = setup({ onShutdown: (child) => child.exit(0) });
    await manager.stop();
    await manager.start();
    await manager.stop();
    await manager.stop();
    expect(manager.status.phase).toBe("stopped");
  });

  test("a crash after ready is reported as failed, with the output", async () => {
    const { manager, spawner } = setup();
    await manager.start();
    spawner.child.say("fatal: out of memory", "stderr");
    spawner.child.exit(137);
    expect(manager.status).toMatchObject({ phase: "failed", log: ["stderr: fatal: out of memory"] });
  });
});

describe("SidecarManager.restart", () => {
  const PROGRAM = `C:/data/binaries/${HARNESS_NAME}-api-abc1234.exe`;
  const URL_NEW = "http://127.0.0.1:50999";

  test("replaces the child: a polite stop of the old one, a new token and program, the new endpoint", async () => {
    const { manager, spawner, requests, phases } = setup({ tokens: true, onShutdown: (child) => child.exit(0) });
    await manager.start();
    const old = spawner.child;
    spawner.queue.push(new FakeChild());
    spawner.onSpawn = (child) => child.say(listening(URL_NEW));
    const endpoint = await manager.restart({ program: PROGRAM });
    expect(endpoint).toEqual({ url: URL_NEW, token: "agha_launch_2" });
    expect(requests.find((request) => request.method === "POST")).toEqual({ url: `${URL_OK}${SHUTDOWN_PATH}`, method: "POST", auth: "Bearer agha_launch_1" });
    expect(old.killed).toBe(0);
    expect(spawner.specs[0]!.program).toBeUndefined();
    expect(spawner.specs[1]).toMatchObject({ program: PROGRAM, env: { [LAUNCH_TOKEN_ENV]: "agha_launch_2" } });
    expect(phases).toEqual(["starting:spawn", "starting:listening", "starting:health", "ready", "restarting", "starting:listening", "starting:health", "ready"]);
    expect(manager.status).toEqual({ phase: "ready", url: URL_NEW });
  });

  test("works when the old child is already gone (after host.drain)", async () => {
    const { manager, spawner, requests } = setup({ swapPending: () => true });
    await manager.start();
    spawner.child.exit(0);
    expect(manager.status.phase).toBe("restarting");
    spawner.queue.push(new FakeChild());
    await manager.restart({ program: PROGRAM });
    expect(requests.some((request) => request.method === "POST")).toBe(false);
    expect(manager.status.phase).toBe("ready");
  });

  test.each<[string, boolean, SidecarStatus["phase"]]>([
    ["a swap is pending", true, "restarting"],
    ["no swap is pending", false, "failed"],
  ])("the child exits while %s: %s", async (_name, pending, phase) => {
    const { manager, spawner } = setup({ swapPending: () => pending });
    await manager.start();
    spawner.child.exit(0);
    expect(manager.status.phase).toBe(phase);
  });

  test("a failed restart ends failed with the log, and a restart of the previous program recovers", async () => {
    const { manager, spawner } = setup({ onShutdown: (child) => child.exit(0) });
    await manager.start();
    spawner.queue.push(new FakeChild());
    spawner.onSpawn = (child) => {
      child.say("bad build", "stderr");
      child.exit(2);
    };
    const failure = await manager.restart({ program: PROGRAM }).then(
      () => null,
      (error: Error & { log?: readonly string[] }) => error,
    );
    expect(failure?.message).toMatch(/exited \(code 2/);
    expect(manager.status).toMatchObject({ phase: "failed", log: ["stderr: bad build"] });
    spawner.queue.push(new FakeChild());
    spawner.onSpawn = (child) => child.say(listening());
    await manager.restart({ program: "previous" });
    expect(spawner.specs.at(-1)!.program).toBe("previous");
    expect(manager.status.phase).toBe("ready");
  });

  test("a restart waits for the listening line longer than a first start does", async () => {
    const { manager, spawner } = setup({ restartListenTimeoutMs: 400, onShutdown: (child) => child.exit(0) });
    await manager.start();
    spawner.queue.push(new FakeChild());
    spawner.onSpawn = (child) => void setTimeout(() => child.say(listening(URL_NEW)), 120); // over the 50 ms of a start
    await manager.restart({ program: PROGRAM });
    expect(manager.status).toEqual({ phase: "ready", url: URL_NEW });
  });

  test("a restart while one runs is refused", async () => {
    const { manager, spawner } = setup({ onShutdown: (child) => child.exit(0) });
    await manager.start();
    spawner.queue.push(new FakeChild());
    const first = manager.restart({ program: PROGRAM });
    await expect(manager.restart({ program: PROGRAM })).rejects.toThrow(/already restarting/);
    await first;
  });
});

describe("SidecarManager concurrency", () => {
  test("two starts in the same tick spawn once and the second is refused", async () => {
    const { manager, spawner } = setup();
    const first = manager.start();
    const second = manager.start();
    await expect(second).rejects.toThrow(/cannot start while starting/);
    await first;
    expect(spawner.specs).toHaveLength(1);
    expect(manager.status.phase).toBe("ready");
  });

  test("a stop while the spawn is pending ends the start and leaves no child", async () => {
    const { manager, spawner } = setup();
    let release: () => void = () => undefined;
    spawner.hold = new Promise<void>((resolve) => (release = resolve));
    const started = manager.start().then(
      () => null,
      (error: Error) => error,
    );
    const stopped = manager.stop();
    release();
    await stopped;
    expect((await started)?.message).toMatch(/stopped while it was starting/);
    expect(spawner.child.alive).toBe(false);
    expect(manager.status.phase).toBe("stopped");
  });

  test("a stop while the child has not yet said where it listens kills it", async () => {
    const { manager, spawner } = setup();
    spawner.onSpawn = () => undefined;
    const started = manager.start().then(
      () => null,
      (error: Error) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    await manager.stop();
    expect(await started).toBeInstanceOf(Error);
    expect(spawner.child.alive).toBe(false);
    expect(manager.status.phase).toBe("stopped");
  });

  test("it can start again after a stop during starting", async () => {
    const { manager, spawner } = setup();
    spawner.onSpawn = () => undefined;
    const started = manager.start().catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await manager.stop();
    await started;
    spawner.child = new FakeChild();
    spawner.onSpawn = (child) => child.say(listening());
    await manager.start();
    expect(manager.status.phase).toBe("ready");
  });
});

// The expectation is written out here, independently of the table in the source.
const LEGAL: Record<string, Record<string, string>> = {
  idle: { begin_start: "starting" },
  starting: { advance: "starting", become_ready: "ready", begin_stop: "stopping", fail: "failed" },
  ready: { begin_restart: "restarting", begin_stop: "stopping", fail: "failed" },
  restarting: { advance: "starting", begin_stop: "stopping", fail: "failed" },
  stopping: { finish_stop: "stopped" },
  stopped: { begin_start: "starting" },
  failed: { begin_start: "starting" },
};

describe("sidecar transition table", () => {
  const cases = Object.values(SidecarPhase).flatMap((phase) => Object.values(SidecarEvent).map((event) => [phase, event, LEGAL[phase]![event] ?? null] as const));
  test.each(cases)("%s + %s -> %s", (phase, event, expected) => {
    expect(nextSidecarPhase(phase, event)).toBe(expected as SidecarPhase | null);
  });

  test("the table has a row for every phase", () => {
    expect(Object.keys(SIDECAR_TRANSITIONS).sort()).toEqual(Object.values(SidecarPhase).sort());
  });

  // start() is legal only where begin_start is: reach each phase through the public API
  const reach: Record<string, (t: ReturnType<typeof setup>) => Promise<void>> = {
    idle: async () => undefined,
    starting: async ({ manager }) => void manager.start().catch(() => null),
    ready: async ({ manager }) => void (await manager.start()),
    restarting: async ({ manager, spawner }) => {
      await manager.start();
      spawner.child.exit(0); // this test's setup says a swap is pending
    },
    stopping: async ({ manager }) => {
      await manager.start();
      void manager.stop();
    },
    stopped: async ({ manager }) => {
      await manager.start();
      await manager.stop();
    },
    failed: async ({ manager, spawner }) => {
      spawner.onSpawn = (child) => child.exit(1);
      await manager.start().catch(() => null);
    },
  };
  test.each(Object.keys(reach))("start() from %s is accepted only where the table allows it", async (phase) => {
    const t = setup({ swapPending: () => true });
    await reach[phase]!(t);
    expect(t.manager.status.phase).toBe(phase as SidecarPhase);
    t.spawner.child = new FakeChild();
    t.spawner.onSpawn = (child) => child.say(listening());
    const outcome = await t.manager.start().then(
      () => "started",
      () => "refused",
    );
    expect(outcome).toBe(LEGAL[phase]!["begin_start"] === undefined ? "refused" : "started");
  });
});
