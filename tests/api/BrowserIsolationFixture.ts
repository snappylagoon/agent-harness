import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spyOn } from "bun:test";

import { FakePtyDriver } from "@agent-harness/host";
import { HARNESS_PREFIX, METHODS, Scope, WS_PATH, WS_SUBPROTOCOL } from "@agent-harness/protocol";
import type { Dispatcher, DispatchInput, SubscribeInput } from "@agent-harness/api";
import { WEB_ACTIVE_FILE } from "@agent-harness/api";

import * as dispatcherOwner from "@agent-harness/api";
import { ANN, Frames, cleanup, startServer } from "./Support";

export type Observation = { phase: string; method: string; origin: string | null; host: string | null; path: string; query: string; status: number; destination: string | null; hasAuthorization: boolean; hasCookie: boolean };
export type BrowserProbe = { method: string; verb: string; path: string; body?: unknown; raw?: boolean };

/** Real API transports and dispatcher; only the auth/provider/pty adapters and data are synthetic. */
export async function browserIsolationFixture(root: string) {
  mkdirSync(root, { recursive: true });
  const token = `agha_g1b_${crypto.randomUUID().replaceAll("-", "")}`;
  const privateText = `g1b-private-${crypto.randomUUID()}`;
  const driver = new FakePtyDriver();
  const webBundleDir = join(root, "public-web-bundle");
  mkdirSync(join(webBundleDir, "g1b"), { recursive: true });
  writeFileSync(join(webBundleDir, WEB_ACTIVE_FILE), JSON.stringify({ version: "g1b", prev: null }));
  writeFileSync(join(webBundleDir, "g1b", "index.html"), "<!doctype html><title>Public synthetic app bundle</title><script>parent.postMessage({g1bApiDocumentExecuted:true},'*')</script><p>public code only</p>");
  writeFileSync(join(webBundleDir, "g1b", "module.js"), "globalThis.G1B_API_MODULE_EXECUTED = true;");
  let phase = "trusted_before";
  const requests: Observation[] = [];
  const dispatches: { phase: string; method: string; authenticated: boolean }[] = [];
  const subscriptions: { phase: string; method: string }[] = [];
  const opens: { phase: string }[] = [];
  const messages: { phase: string; authenticated: boolean }[] = [];
  const makeDispatcher = dispatcherOwner.createDispatcher;
  const dispatchSpy = spyOn(dispatcherOwner, "createDispatcher").mockImplementation((host, options) => {
    const real = makeDispatcher(host, options);
    return Object.assign(async (input: DispatchInput) => {
      dispatches.push({ phase, method: input.method, authenticated: input.caller !== null });
      return await real(input);
    }, {
      subscribe: async (input: SubscribeInput) => { subscriptions.push({ phase, method: input.method }); return await real.subscribe(input); },
      unbound: () => real.unbound(),
    }) as Dispatcher;
  });
  const serve = Bun.serve.bind(Bun);
  const serveSpy = spyOn(Bun, "serve").mockImplementation(((options: any) => {
    const fetch = options.fetch;
    const ws = options.websocket;
    return serve({ ...options,
      fetch: async (request: Request, server: unknown) => {
        const response = await fetch(request, server);
        const url = new URL(request.url);
        requests.push({ phase, method: request.method, origin: request.headers.get("origin"), host: request.headers.get("host"), path: url.pathname, query: url.search, status: response?.status ?? 101,
          destination: request.headers.get("sec-fetch-dest"), hasAuthorization: request.headers.has("authorization"), hasCookie: request.headers.has("cookie") });
        return response;
      },
      websocket: { ...ws,
        open(socket: any) { opens.push({ phase }); return ws.open(socket); },
        message(socket: any, data: any) { messages.push({ phase, authenticated: socket.data.conn.kind === "authenticated" }); return ws.message(socket, data); },
      },
    });
  }) as typeof Bun.serve);
  let running: Awaited<ReturnType<typeof startServer>>;
  try {
    running = await startServer({
      auth: {
        authenticators: () => ["g1b-synthetic"],
        authenticate: async (credential) => credential.token === token
          ? { ok: true, caller: ANN, tenant: "default", scopes: [Scope.Any], tokenId: "g1b", by: "g1b-synthetic" }
          : { ok: false, code: "auth_invalid", message: "unknown synthetic token" },
      },
      workspaces: join(root, "workspaces"),
      terminals: { enabled: true, driver, registry: { coalesceMs: 1, env: () => ({ PATH: "/bin" }) },
        probe: { platform: "linux", env: { SHELL: "/bin/bash" }, which: () => null, exists: (path) => path === "/bin/bash", wslDistros: () => [] } },
    }, { webBundleDir, ws: { authTimeoutSeconds: .5, heartbeatSeconds: 1, maxConnections: 4, maxFrameBytes: 4096 }, limits: { jsonBytes: 4096, uploadBytes: 8192 } });
  } finally {
    serveSpy.mockRestore();
    dispatchSpy.mockRestore();
  }
  const trusted = async (verb: string, path: string, body?: unknown) => {
    const response = await fetch(running.url + path, { method: verb, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, text: await response.text() };
  };
  const made = await trusted("POST", `${HARNESS_PREFIX}/sessions`, { title: privateText });
  assert.equal(made.status, 201);
  const sessionId: string = JSON.parse(made.text).data.session.id;
  const file = await running.host.attach({ caller: ANN, sessionId, name: "g1b-private.txt", mediaType: "text/plain", data: new TextEncoder().encode(privateText) });
  const terminal = await trusted("POST", `${HARNESS_PREFIX}/terminals`, { cols: 80, rows: 24 });
  assert.equal(terminal.status, 200);
  const terminalId: string = JSON.parse(terminal.text).data.id;
  const trustedSocket = async () => {
    const frames = await Frames.open(running.url);
    assert.equal((await frames.hello(token)).ctl, "auth.ok");
    return frames;
  };
  const probe = (method: string, body?: unknown, raw = false): BrowserProbe => {
    const definition = (METHODS as any)[method];
    assert.ok(definition?.rest, method);
    return { method, verb: definition.rest.verb,
      path: definition.rest.route.replace("{session_id}", sessionId).replace("{file_id}", file.id).replace("{id}", terminalId) + (method === "files.attach" ? "?name=hostile.txt" : ""),
      ...(body === undefined ? {} : { body }), ...(raw ? { raw: true } : {}) };
  };
  const probes = [probe("sessions.get"), probe("sessions.list"), probe("sessions.create", { title: "hostile" }),
    probe("sessions.update", { title: "hostile" }), probe("files.read"), probe("files.attach", "hostile", true),
    probe("files.delete"), probe("presence.set", { client_id: "g1b-hostile", visible: true }),
    probe("terminals.create", { cols: 80, rows: 24 }), probe("terminals.get"), probe("events.read"), probe("meta.info")];
  const privateCount = () => dispatches.filter((row) => row.phase === phase && (METHODS as any)[row.method]?.scope !== Scope.Public).length;
  const snapshot = () => ({ requests: requests.filter((row) => row.phase === phase),
    dispatches: dispatches.filter((row) => row.phase === phase), subscriptions: subscriptions.filter((row) => row.phase === phase),
    opens: opens.filter((row) => row.phase === phase).length, messages: messages.filter((row) => row.phase === phase),
    privilegedDispatches: privateCount(), spawnedPtys: driver.spawned.length, typed: driver.last.typed });
  const checkPrivate = async () => {
    assert.equal((await trusted("GET", `${HARNESS_PREFIX}/sessions/${sessionId}`)).status, 200);
    const response = await trusted("GET", `${HARNESS_PREFIX}/files/${file.id}/content`);
    assert.equal(response.status, 200); assert.equal(response.text, privateText);
    assert.equal(driver.spawned.length, 1); assert.equal(driver.last.typed, "");
    assert.equal(driver.last.killed, 0);
    assert.equal(JSON.parse((await trusted("GET", `${HARNESS_PREFIX}/sessions/${sessionId}`)).text).data.session.title, privateText);
    assert.equal(JSON.parse((await trusted("GET", `${HARNESS_PREFIX}/sessions`)).text).data.items.length,1);
    assert.equal(JSON.parse((await trusted("GET", `${HARNESS_PREFIX}/sessions/${sessionId}/files`)).text).data.items.length,1);
  };
  await checkPrivate();
  assert.ok(dispatches.some((row) => row.method === "sessions.get"), "real dispatcher observer must see trusted controls");
  assert.ok(requests.some((row) => row.status === 200), "real server observer must see trusted controls");
  return { running, probes, sessionId, fileId: file.id, terminalId, requests, dispatches, subscriptions,
    setPhase: (next: string) => { phase = next; }, snapshot, trusted, trustedSocket, checkPrivate,
    assertNoSecrets: (value: unknown) => { const text = JSON.stringify(value); assert.ok(!text.includes(token)); assert.ok(!text.includes(privateText)); },
    close: cleanup,
    wsPath: WS_PATH, wsProtocol: WS_SUBPROTOCOL };
}
