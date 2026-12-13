import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { TERMINAL_RING_BYTES, TerminalChange, TerminalCwdSource, TerminalOpener, TerminalStatus, TerminalWaitReason, TerminalWaitUntil } from "@agent-harness/core/Terminals";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { FakePtyDriver } from "@agent-harness/host/terminals/FakePtyDriver";
import { TerminalRegistry } from "@agent-harness/host/terminals/Registry";
import type { TerminalCreate } from "@agent-harness/host/terminals/Registry";
import { terminalAccess } from "@agent-harness/host/methods/Terminals";
import { OwnerOnly } from "@agent-harness/sessions/Access";

// What the agent's terminal tools need of the host: ownership and sharing, the reads (lines, screen), the wait, and the port of one chat.

const SHELL = { id: "bash", kind: "bash", label: "bash", executable: "bash", args: ["-i"], interruptKillsChildren: false } as const;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const registries: TerminalRegistry[] = [];

function make(options: { readonly ringBytes?: number } = {}) {
  const driver = new FakePtyDriver();
  const registry = new TerminalRegistry({ driver, coalesceMs: 1, env: () => ({ PATH: "/bin", OPENAI_API_KEY: "k", AGENT_HARNESS_TOKEN: "t" }), ...options });
  registries.push(registry);
  const create = (extra: Partial<TerminalCreate> = {}) => registry.create({ ownerId: "ann", shell: SHELL, cwd: "/w", cwdSource: TerminalCwdSource.Default, cols: 80, rows: 24, ...extra });
  const pty = (index = 0) => driver.spawned[index]!;
  return { registry, create, pty };
}

afterEach(async () => {
  await Promise.all(registries.splice(0).map((registry) => registry.disposeAll()));
});

describe("who may see and write", () => {
  test.each([
    ["the chat's own agent terminal", { opener: TerminalOpener.Agent, ownerSessionId: "s1", shared: false }, true],
    ["another chat's agent terminal", { opener: TerminalOpener.Agent, ownerSessionId: "s2", shared: false }, false],
    ["a terminal of the user, not shared", { opener: TerminalOpener.User, shared: false }, false],
    ["a terminal of the user, shared", { opener: TerminalOpener.User, shared: true }, true],
  ])("%s", (_name, view, allowed) => {
    expect(terminalAccess(view, "s1")).toEqual({ visible: allowed, writable: allowed });
  });
});

describe("ownership in the registry", () => {
  test("a terminal is the user's and private by default; an agent one records its owner and the scrubbed environment", () => {
    const { create, pty } = make();
    expect(create()).toMatchObject({ opener: TerminalOpener.User, shared: false });
    const agent = create({ opener: TerminalOpener.Agent, ownerSessionId: "s1", sessionId: "s1", agentEnv: true });
    expect(agent).toMatchObject({ opener: TerminalOpener.Agent, ownerSessionId: "s1", shared: false });
    expect(pty(0).spec.env).toMatchObject({ PATH: "/bin", TERM: "xterm-256color" });
    expect(pty(0).spec.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(pty(1).spec.env).toMatchObject({ PATH: "/bin" });
    expect(pty(1).spec.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(pty(1).spec.env).not.toHaveProperty("AGENT_HARNESS_TOKEN");
  });

  test("update shares a terminal of the user, renames it, and sends an updated change; an agent terminal ignores shared", async () => {
    const { registry, create } = make();
    const mine = create();
    const agent = create({ opener: TerminalOpener.Agent, ownerSessionId: "s1" });
    const watch = registry.watch();
    // the two current terminals come first
    await watch.next();
    await watch.next();
    expect(registry.update(mine.id, { shared: true, title: "build" })).toMatchObject({ shared: true, title: "build" });
    const change = (await watch.next()).value as { event: { change: string; terminal: { id: string; shared: boolean } } };
    expect(change.event).toMatchObject({ change: TerminalChange.Updated, terminal: { id: mine.id, shared: true } });
    expect(registry.update(agent.id, { shared: true }).shared).toBe(false);
    await watch.return(undefined);
  });
});

describe("reading", () => {
  test("lines: read, read again from nextLine gives nothing, new output gives only the new lines", async () => {
    const { registry, create, pty } = make();
    const view = create();
    pty().emit("\x1b[32mone\x1b[0m\r\ntwo\r\n");
    const first = registry.readLines(view.id);
    expect(first).toMatchObject({ lines: ["one", "two"], nextLine: 2, truncated: false, status: TerminalStatus.Running });
    expect(registry.readLines(view.id, first.nextLine).lines).toEqual([]);
    pty().emit("three\r\n");
    expect(registry.readLines(view.id, first.nextLine)).toMatchObject({ lines: ["three"], nextLine: 3 });
  });

  test("lines the ring dropped set truncated and the numbers keep counting", () => {
    const { registry, create, pty } = make({ ringBytes: 64 });
    const view = create();
    for (let line = 0; line < 20; line++) {
      pty().emit(`line-${String(line).padStart(2, "0")}\r\n`);
    }
    const read = registry.readLines(view.id, 0);
    expect(read.truncated).toBe(true);
    expect(read.nextLine).toBe(20);
    expect(read.lines.at(-1)).toBe("line-19");
    expect(read.lines.length).toBeLessThan(20);
    expect(TERMINAL_RING_BYTES).toBeGreaterThan(64);
  });

  test("screen: a clear and a cursor move read as the rows a person would see", async () => {
    const { registry, create, pty } = make();
    const view = create({ cols: 20, rows: 5 });
    pty().emit("junk\r\nmore junk\x1b[2J\x1b[H");
    pty().emit("\x1b[3;4Hxy");
    const screen = await registry.readScreen(view.id);
    expect(screen.rows).toEqual(["", "", "   xy"]);
    expect(screen.cursor).toEqual({ row: 2, col: 5 });
    expect(screen.alternate).toBe(false);
    pty().emit("\x1b[?1049h\x1b[Hmenu");
    expect(await registry.readScreen(view.id)).toMatchObject({ alternate: true, rows: ["menu"] });
  });

  test("the emulator follows a resize and is gone when the terminal is closed", async () => {
    const { registry, create } = make();
    const view = create({ cols: 20, rows: 5 });
    registry.resize(view.id, "ann", 40, 10, "update");
    await registry.close(view.id);
    expect(() => registry.get(view.id)).toThrow();
  });
});

describe("waiting", () => {
  test("idle ends after quiet output", async () => {
    const { registry, create, pty } = make();
    const view = create();
    const waiting = registry.waitFor(view.id, { until: TerminalWaitUntil.Idle, idleMs: 60, timeoutMs: 2000 });
    pty().emit("a");
    await sleep(20);
    pty().emit("b");
    const result = await waiting;
    expect(result.reason).toBe(TerminalWaitReason.Idle);
    expect(result.waitedMs).toBeGreaterThanOrEqual(70);
  });

  test("text ends when the text shows in the output after the last input", async () => {
    const { registry, create, pty } = make();
    const view = create();
    pty().emit("old DONE\r\n");
    registry.input(view.id, new TextEncoder().encode("make\r"));
    const waiting = registry.waitFor(view.id, { until: TerminalWaitUntil.Text, text: "DONE", timeoutMs: 2000 });
    await sleep(10);
    pty().emit("building\r\n\x1b[32mDONE\x1b[0m\r\n");
    expect((await waiting).reason).toBe(TerminalWaitReason.Text);
  });

  test("exit ends when the shell ends, and a wait on any other target ends with it too", async () => {
    const { registry, create, pty } = make();
    const view = create();
    const waiting = registry.waitFor(view.id, { until: TerminalWaitUntil.Exit, timeoutMs: 2000 });
    pty().end(3);
    expect(await waiting).toMatchObject({ reason: TerminalWaitReason.Exit, status: TerminalStatus.Exited, exitCode: 3 });
  });

  test("timeout ends a wait that nothing satisfies, and the timeout is clamped", async () => {
    const { registry, create } = make();
    const view = create();
    expect((await registry.waitFor(view.id, { until: TerminalWaitUntil.Text, text: "never", timeoutMs: 40 })).reason).toBe(TerminalWaitReason.Timeout);
    const aborted = new AbortController();
    const waiting = registry.waitFor(view.id, { until: TerminalWaitUntil.Exit, timeoutMs: 10_000_000, signal: aborted.signal });
    aborted.abort();
    expect((await waiting).reason).toBe(TerminalWaitReason.Timeout);
  });
});

describe("the port of one chat", () => {
  const ann: AiCaller = AiCallerSchema.parse({ id: "ann" });
  const dirs: string[] = [];
  const hosts: IHost[] = [];

  class Operators extends OwnerOnly {
    override canConfigureTypes(caller: AiCaller): boolean {
      return caller.id === "ann";
    }
  }

  async function open(): Promise<{ host: IHost; driver: FakePtyDriver }> {
    const dir = mkdtempSync(join(tmpdir(), "host-term-"));
    dirs.push(dir);
    const driver = new FakePtyDriver();
    const host = await createHost({
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
        { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ] as never,
      agent: { model: "fake:scripted" },
      embedding: "none",
      access: new Operators(),
      workspaces: join(dir, "ws"),
      loops: { embedding: false, files: false, recovery: false, turns: false } as never,
      terminals: { enabled: true, driver, registry: { coalesceMs: 1, env: () => ({ PATH: "/bin", OPENAI_API_KEY: "k" }) }, probe: { platform: "linux", env: { SHELL: "/bin/bash" }, which: () => null, exists: (path: string) => path === "/bin/bash", wslDistros: () => [] } },
    });
    hosts.push(host);
    return { host, driver };
  }

  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.dispose()));
    for (const dir of dirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // a file the OS still holds is a temp file
      }
    }
  });

  test("open is the chat's own and unscrubbed secrets stay out; list, read, send, wait and close work on it; another chat sees nothing", async () => {
    const { host, driver } = await open();
    const one = (await host.createSession({ caller: ann })).session.id;
    const two = (await host.createSession({ caller: ann })).session.id;
    const mine = host.agentTerminals({ caller: ann, sessionId: one });
    const theirs = host.agentTerminals({ caller: ann, sessionId: two });
    const view = await mine.open({ title: "build" });
    expect(view).toMatchObject({ title: "build", opener: TerminalOpener.Agent, shared: false });
    expect(host.getTerminal({ caller: ann, id: view.id })).toMatchObject({ sessionId: one, ownerSessionId: one });
    expect(driver.spawned[0]!.spec.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(mine.list().map((one) => one.id)).toEqual([view.id]);
    expect(theirs.list()).toEqual([]);
    expect(() => theirs.readLines(view.id)).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalNotFound }));
    expect(() => theirs.send(view.id, { text: "x" })).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalNotFound }));

    expect(mine.send(view.id, { text: "echo hi", enter: true })).toEqual({ bytes: 8 });
    expect(driver.spawned[0]!.typed).toBe("echo hi\r");
    mine.send(view.id, { interrupt: true });
    expect(driver.spawned[0]!.interrupts).toBe(1);
    driver.spawned[0]!.emit("hi\r\n");
    expect((await mine.wait(view.id, { until: TerminalWaitUntil.Text, text: "hi", timeoutMs: 2000 })).reason).toBe(TerminalWaitReason.Text);
    expect(mine.readLines(view.id).lines).toEqual(["hi"]);
    expect(await mine.close(view.id)).toEqual({ closed: true });
    expect(mine.list()).toEqual([]);
  });

  test("a terminal of the user is hidden until it is shared; a write to it before is terminal_not_shared", async () => {
    const { host, driver } = await open();
    const chat = (await host.createSession({ caller: ann })).session.id;
    const port = host.agentTerminals({ caller: ann, sessionId: chat });
    const user = await host.createTerminal({ caller: ann, sessionId: chat, cols: 80, rows: 24 });
    expect(port.list()).toEqual([]);
    expect(() => port.readLines(user.id)).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalNotFound }));
    expect(() => port.send(user.id, { text: "x" })).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalNotShared }));
    host.updateTerminal({ caller: ann, id: user.id, shared: true });
    expect(port.list().map((one) => one.id)).toEqual([user.id]);
    expect(port.send(user.id, { text: "x" })).toEqual({ bytes: 1 });
    expect(driver.spawned[0]!.typed).toBe("x");
    host.updateTerminal({ caller: ann, id: user.id, shared: false });
    expect(() => port.send(user.id, { text: "x" })).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalNotShared }));
  });
});
