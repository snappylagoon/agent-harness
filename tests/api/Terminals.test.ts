import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakePtyDriver } from "@agent-harness/host";
import type { HostOptions } from "@agent-harness/host";
import { TERMINAL_PAUSE_ABOVE } from "@agent-harness/core";
import { HARNESS_PREFIX, META_PATH, WS_PATH, WS_SUBPROTOCOL } from "@agent-harness/protocol";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { AiCaller } from "@agent-harness/core";

import { ANN, Frames, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// Terminals over a real server and a scripted pty: the gate, the scope, the operator rule, the stream over a socket (offsets, input, ack, lagged,
// watch), the WebSocket Origin check, and that stopping the engine closes every terminal. The registry rules are in tests/host/TerminalRegistry.test.ts.

const T = `${HARNESS_PREFIX}/terminals`;
const temp = mkdtempSync(join(tmpdir(), "api-term-"));
const driver = new FakePtyDriver();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Only `ann` is an operator of the host. */
class Operators extends OwnerOnly {
  override canConfigureTypes(caller: AiCaller): boolean {
    return caller.id === "ann";
  }
}

const options = (extra: Partial<HostOptions> = {}): Partial<HostOptions> => ({
  workspaces: join(temp, "ws"),
  access: new Operators(),
  terminals: { enabled: true, driver, registry: { coalesceMs: 1, stallMs: 150, env: () => ({ PATH: "/bin" }) }, probe: { platform: "linux", env: { SHELL: "/bin/bash" }, which: () => null, exists: (path: string) => path === "/bin/bash", wslDistros: () => [] } },
  ...extra,
});

let running: Running;
beforeAll(async () => {
  running = await startServer(options(), { corsOrigins: ["https://chat.example"] });
});
afterEach(() => {
  // each test starts with the terminals it makes
});
afterAll(async () => {
  await cleanup();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const create = async (body: Record<string, unknown> = {}, token?: string) => await call(running, "POST", T, { body: { cols: 80, rows: 24, ...body }, ...(token === undefined ? {} : { token }) });

async function socket(token = "agha_ann_secret"): Promise<Frames> {
  const frames = await Frames.open(running.url);
  expect((await frames.hello(token)).ctl).toBe("auth.ok");
  return frames;
}

describe("the gate, the scope and the operator", () => {
  test("a host with terminals off answers terminals_not_configured (503) and says so in meta.info", async () => {
    const off = await startServer({ workspaces: join(temp, "off") });
    const refused = await call(off, "POST", T, { body: { cols: 80, rows: 24 } });
    expect(refused.status).toBe(503);
    expect(refused.json.error.code).toBe("terminals_not_configured");
    expect((await call(off, "GET", META_PATH)).json.data.features.terminals).toBe(false);
    expect((await call(running, "GET", META_PATH)).json.data.features.terminals).toBe(true);
  });

  test.each([
    ["create without terminals:run", "POST", T, "agha_reader_secret", { cols: 80, rows: 24 }, "forbidden_scope", 403],
    ["list without terminals:read", "GET", T, "agha_reader_secret", undefined, "forbidden_scope", 403],
    ["shells without terminals:read", "GET", `${HARNESS_PREFIX}/terminal-shells`, "agha_reader_secret", undefined, "forbidden_scope", 403],
    ["create by a caller who is not an operator", "POST", T, "agha_bob_secret", { cols: 80, rows: 24 }, "session_forbidden", 403],
  ] as const)("%s", async (_name, verb, path, token, body, code, status) => {
    const out = await call(running, verb, path, { token, ...(body === undefined ? {} : { body }) });
    expect(out.status).toBe(status);
    expect(out.json.error.code).toBe(code);
  });
});

describe("a terminal over REST", () => {
  test("create, list, get, resize, close, the shells and the refusals", async () => {
    const made = await create({ title: "work", idempotency_key: "one" });
    expect(made.status).toBe(200);
    expect(made.json.data).toMatchObject({ title: "work", shell: "bash", status: "running", cols: 80, rows: 24, head: 0, cwd_source: "default", exit_code: null });
    expect((await create({ idempotency_key: "one" })).json.data.id).toBe(made.json.data.id);
    const id = made.json.data.id;
    expect((await call(running, "GET", T)).json.data.items.map((one: { id: string }) => one.id)).toContain(id);
    expect((await call(running, "GET", `${T}/${id}`)).json.data.id).toBe(id);
    expect((await call(running, "POST", `${T}/${id}/resize`, { body: { cols: 100, rows: 40, intent: "claim" } })).json.data).toEqual({ cols: 100, rows: 40, owner: true });
    expect((await call(running, "GET", `${HARNESS_PREFIX}/terminal-shells`)).json.data.items[0]).toMatchObject({ id: "bash", kind: "bash" });
    expect((await call(running, "GET", `${T}/nope`)).json.error.code).toBe("terminal_not_found");
    expect((await call(running, "GET", `${T}/nope`)).status).toBe(404);
    expect((await create({ shell: "zsh" })).json.error.code).toBe("terminal_shell_not_found");
    expect((await create({ cwd: "/etc" })).json.error.code).toBe("terminal_cwd_invalid");
    expect((await create({ session_id: "nope" })).json.error.code).toBe("session_not_found");
    expect((await call(running, "DELETE", `${T}/${id}`)).json.data).toEqual({ closed: true });
    expect(driver.spawned.find((pty) => pty.killed > 0)).toBeDefined();
    expect((await call(running, "GET", `${T}/${id}`)).status).toBe(404);
  });
});

describe("the stream over a socket", () => {
  test("attach pushes output with offsets, input and ack are requests, an exit ends it", async () => {
    const id = (await create()).json.data.id;
    const pty = driver.last;
    pty.emit("hi ");
    const frames = await socket();
    frames.send({ id: 1, method: "terminals.attach", params: { id } });
    const started = await frames.next();
    expect(started).toMatchObject({ id: 1, result: { sub: expect.any(String) } });
    const first = await frames.next();
    expect(first).toMatchObject({ sub: started.result.sub, cursor: "3", event: { kind: "output", offset: 0 } });
    expect(Buffer.from(first.event.data_b64, "base64").toString()).toBe("hi ");
    pty.emit("there");
    expect(await frames.next()).toMatchObject({ cursor: "8", event: { kind: "output", offset: 3 } });

    frames.send({ id: 2, method: "terminals.input", params: { id, data_b64: Buffer.from("ls\r").toString("base64") } });
    expect(await frames.next()).toEqual({ id: 2, result: { bytes: 3 } });
    expect(pty.typed).toBe("ls\r");
    frames.send({ id: 3, method: "terminals.input", params: { id, data_b64: Buffer.alloc(70_000).toString("base64") } });
    expect((await frames.next()).error.code).toBe("terminal_input_too_large");
    frames.send({ id: 4, method: "terminals.ack", params: { id, chars: 8 } });
    expect(await frames.next()).toEqual({ id: 4, result: {} });

    pty.end(3);
    expect(await frames.next()).toMatchObject({ event: { kind: "exit", exit_code: 3 } });
    expect(await frames.next()).toMatchObject({ ctl: "closed", reason: "ended" });
    frames.socket.close();
  });

  test("a second attach resumes from its offset; an unknown terminal refuses the subscription", async () => {
    const id = (await create()).json.data.id;
    driver.last.emit("abcdef");
    const frames = await socket();
    frames.send({ id: 1, method: "terminals.attach", params: { id, after: "4" } });
    await frames.next();
    expect(await frames.next()).toMatchObject({ cursor: "6", event: { kind: "output", offset: 4 } });
    frames.send({ id: 2, method: "terminals.attach", params: { id: "nope" } });
    expect((await frames.next()).error.code).toBe("terminal_not_found");
    frames.send({ id: 3, method: "terminals.attach", params: { id, after: "x" } });
    expect((await frames.next()).error.code).toBe("invalid_params");
    frames.socket.close();
  });

  test("a reader that never acks is closed lagged with the cursor to continue from", async () => {
    const id = (await create()).json.data.id;
    const frames = await socket();
    frames.send({ id: 1, method: "terminals.attach", params: { id } });
    await frames.next();
    driver.last.emit("x".repeat(TERMINAL_PAUSE_ABOVE + 10));
    const seen = await frames.until((frame) => frame.ctl === "closed", 5000);
    const closed = seen.at(-1);
    expect(closed).toMatchObject({ ctl: "closed", reason: "lagged" });
    expect(Number(closed.cursor)).toBeGreaterThan(0);
    frames.socket.close();
  });

  test("watch tells the current terminals, then a new one and its close", async () => {
    const frames = await socket();
    frames.send({ id: 1, method: "terminals.watch", params: {} });
    await frames.next();
    const current = (await call(running, "GET", T)).json.data.items.length;
    for (let i = 0; i < current; i++) {
      expect((await frames.next()).event.change).toBe("created");
    }
    const id = (await create({ title: "watched" })).json.data.id;
    expect(await frames.next()).toMatchObject({ event: { change: "created", terminal: { id, title: "watched" } } });
    await call(running, "DELETE", `${T}/${id}`);
    expect(await frames.next()).toMatchObject({ event: { change: "closed", terminal: { id } } });
    frames.socket.close();
  });
});

describe("the WebSocket Origin check", () => {
  /** Open a socket with an Origin (Bun lets the client set it); the outcome is whether the upgrade went through. */
  const opens = async (origin: string | null): Promise<boolean> => {
    const headers = origin === null ? {} : { Origin: origin };
    const socket = new WebSocket(running.url.replace("http", "ws") + WS_PATH, { protocols: [WS_SUBPROTOCOL], headers } as never);
    return await new Promise<boolean>((resolve) => {
      socket.addEventListener("open", () => {
        socket.close();
        resolve(true);
      });
      socket.addEventListener("error", () => resolve(false));
      socket.addEventListener("close", () => resolve(false));
    });
  };

  test.each([
    ["no Origin (CLI, SDK, tests)", null, true],
    ["the Windows app", "http://tauri.localhost", true],
    ["the https form", "https://tauri.localhost", true],
    ["macOS and Linux", "tauri://localhost", true],
    ["the dev server", "http://localhost:1420", true],
    ["an origin named for CORS", "https://chat.example", true],
    ["a foreign page", "https://evil.example", false],
    ["a lookalike", "http://tauri.localhost.evil.example", false],
    ["another local port", "http://localhost:3000", false],
  ] as const)("%s", async (_name, origin, allowed) => {
    expect(await opens(origin)).toBe(allowed);
  });
});

describe("stopping the engine", () => {
  test("closes every terminal: each shell tree is killed", async () => {
    const own = new FakePtyDriver();
    const alone = await startServer(options({ terminals: { enabled: true, driver: own, registry: { coalesceMs: 1 }, probe: { platform: "linux", env: { SHELL: "/bin/bash" }, which: () => null, exists: (path: string) => path === "/bin/bash", wslDistros: () => [] } } }));
    await call(alone, "POST", T, { body: { cols: 80, rows: 24 } });
    await call(alone, "POST", T, { body: { cols: 80, rows: 24 } });
    expect(own.spawned).toHaveLength(2);
    await alone.server.stop();
    expect(own.spawned.map((pty) => pty.killed)).toEqual([1, 1]);
    await sleep(0);
  });

  test("host.drain closes them too, and tells the terminal itself", async () => {
    const own = new FakePtyDriver();
    const alone = await startServer(options({ terminals: { enabled: true, driver: own, registry: { coalesceMs: 1 }, probe: { platform: "linux", env: { SHELL: "/bin/bash" }, which: () => null, exists: (path: string) => path === "/bin/bash", wslDistros: () => [] } } }));
    const made = await call(alone, "POST", T, { body: { cols: 80, rows: 24 } });
    own.last.emit("");
    const live = alone.host.attachTerminal({ caller: ANN, id: made.json.data.id });
    await alone.host.hostDrain({ caller: ANN, timeoutSeconds: 1 });
    expect(own.last.killed).toBe(1);
    const notice = await live.next();
    expect(Buffer.from((notice.value as { event: { dataB64: string } }).event.dataB64, "base64").toString()).toContain("the host is restarting");
  });
});
