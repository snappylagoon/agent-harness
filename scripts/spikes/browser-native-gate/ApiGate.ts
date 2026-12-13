import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { METHODS, WEB_BUNDLE_VERSION_PATH, WEB_BUNDLE_PATH_PREFIX } from "@agent-harness/protocol";
import { browserIsolationFixture } from "../../../tests/api/BrowserIsolationFixture";

const root = resolve(import.meta.dir, "../../..");
const scratch = join(root, ".tmp"); mkdirSync(scratch, { recursive: true });
const run = mkdtempSync(join(scratch, "browser-g1b-api-"));
const start = Date.now();
const step = (text: string) => console.log(`[${((Date.now() - start) / 1000).toFixed(1)}s] G1b ${text}`);
const deadline = setTimeout(() => { console.error("STALE: G1b real API proof"); process.exit(2); }, 90000);
const fixture = await browserIsolationFixture(run);
const reports: any[] = [];
const pageRequests: string[] = [];
const browserScript = readFileSync(join(import.meta.dir, "Hostile.js"), "utf8");
let pageServer: ReturnType<typeof Bun.serve>;
let frameServer: ReturnType<typeof Bun.serve>;
let native: ReturnType<typeof Bun.spawn> | undefined;
let saved: unknown;

async function socketCase(origin: string | null, kind: "invalid_token" | "method" | "timeout", host?: string) {
  const socket = new WebSocket(fixture.running.url.replace("http", "ws") + fixture.wsPath,
    { protocols: [fixture.wsProtocol], headers: { ...(origin === null ? {} : { Origin: origin }), ...(host === undefined ? {} : { Host: host }) } } as never);
  const seen: any[] = []; let opened = false;
  return await new Promise<{ opened: boolean; code: number; messages: any[] }>((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error("STALE: G1b socket case")); }, 3500);
    socket.addEventListener("open", () => {
      opened = true;
      if (kind === "invalid_token") socket.send(JSON.stringify({ ctl: "auth.hello", token: "g1b-invalid-token", protocol: { min: 1, max: 1 } }));
      if (kind === "method") for (const [index, method] of ["events.subscribe", "terminals.input", "terminals.attach", "presence.set"].entries())
        socket.send(JSON.stringify({ id: index, method, params: { id: fixture.terminalId, client_id: "g1b-hostile", visible: true } }));
    });
    socket.addEventListener("message", (event) => seen.push(JSON.parse(String(event.data))));
    socket.addEventListener("error", () => { /* close records pre-upgrade refusal too */ });
    socket.addEventListener("close", (event) => { clearTimeout(timer); resolve({ opened, code: event.code, messages: seen }); });
  });
}

try {
  step("real host seeded; trusted REST/private-file controls observed by dispatcher instrumentation");
  fixture.setPhase("origin_probe");
  const host = new URL(fixture.running.url).host;
  const originCases = [
    ["foreign", "http://hostile.invalid", false, undefined], ["null", "null", false, undefined],
    ["lookalike", "http://tauri.localhost.hostile.invalid", false, undefined],
    ["missing", null, true, undefined], ["same_origin", fixture.running.url, true, undefined],
    ["app_origin", "http://tauri.localhost", true, undefined],
    ["rebind_host_equal", "http://g1b-rebind.invalid", true, "g1b-rebind.invalid"],
  ] as const;
  const originResults = [];
  for (const [label, origin, allowed, override] of originCases) {
    const answer = await socketCase(origin, "invalid_token", override);
    assert.equal(answer.opened, allowed, label);
    if (allowed) { assert.equal(answer.code, 4401); assert.ok(answer.messages.every((message) => message.ctl !== "auth.ok")); }
    originResults.push({ label, origin, host: override ?? host, ...answer });
  }
  for (const kind of ["method", "timeout"] as const) {
    const answer = await socketCase(fixture.running.url, kind);
    assert.equal(answer.opened, true); assert.ok(answer.code === 4400 || answer.code === 4401);
    originResults.push({ label: kind, ...answer });
  }
  const originSnapshot = fixture.snapshot();
  assert.equal(originSnapshot.privilegedDispatches, 0); assert.deepEqual(originSnapshot.subscriptions, []);
  assert.ok(originSnapshot.requests.some(row => row.origin === "null" && row.status === 403));
  assert.ok(originSnapshot.requests.some(row => row.host === "g1b-rebind.invalid" && row.status === 101));
  fixture.assertNoSecrets(originResults);
  step("Origin and auth.hello matrix refused foreign/null; permitted-origin/missing-origin sockets gained no authority");

  fixture.setPhase("rest_probe");
  const restResults: { method: string; status: number; sourceOrigin?: string | null }[] = [];
  for (const probe of fixture.probes) {
    const response = await fetch(fixture.running.url + probe.path, { method: probe.verb,
      headers: { Origin: "http://hostile.invalid", "Content-Type": probe.raw ? "text/plain" : "application/json" },
      ...(probe.body === undefined ? {} : { body: probe.raw ? String(probe.body) : JSON.stringify(probe.body) }) });
    assert.equal(response.status, 401, probe.method);
    restResults.push({ method: probe.method, status: response.status });
  }
  for (const [origin, override] of [[null, undefined], ["null", undefined], [fixture.running.url, undefined], ["http://g1b-rebind.invalid", "g1b-rebind.invalid"]] as const) {
    for (const method of ["sessions.get", "presence.set"]) {
      const probe = fixture.probes.find(row => row.method === method)!;
      const response = await fetch(fixture.running.url + probe.path, { method: probe.verb,
        headers: { ...(origin === null ? {} : { Origin: origin }), ...(override === undefined ? {} : { Host: override }), "Content-Type": "application/json" },
        ...(probe.body === undefined ? {} : { body: JSON.stringify(probe.body) }) });
      assert.equal(response.status,401,`${method} / ${origin}`);
      restResults.push({ method, status: response.status, sourceOrigin: origin });
    }
  }
  const restSnapshot = fixture.snapshot(); assert.equal(restSnapshot.privilegedDispatches, 0);
  const publicHealth = await fetch(fixture.running.url + (METHODS["meta.health"].rest!.route));
  assert.equal(publicHealth.status, 200);
  const publicVersion = await fetch(fixture.running.url + WEB_BUNDLE_VERSION_PATH); assert.equal(publicVersion.status, 200);
  const publicModule = await fetch(fixture.running.url + WEB_BUNDLE_PATH_PREFIX + "module.js"); assert.equal(publicModule.status,200);
  const publicRoutes = { health: await publicHealth.json(), webBundleVersion: await publicVersion.json(), module: await publicModule.text() };
  fixture.assertNoSecrets(publicRoutes);
  step("all real REST read/mutation/presence/terminal/file/event requests denied before private dispatch; public routes identified");

  const request = async (input: Request) => {
    const url = new URL(input.url); pageRequests.push(url.pathname + url.search);
    if (url.pathname === "/report") { reports.push(await input.json()); return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*" } }); }
    if (url.pathname === "/redirect-api") return Response.redirect(fixture.running.url + "/healthz?navigation_probe");
    const context = url.searchParams.get("context") ?? "main";
    const config = { context, fixture_origin: pageServer.url.origin, frame_origin: frameServer.url.origin,
      api_origin: fixture.running.url, ws_url: fixture.running.url.replace("http", "ws") + fixture.wsPath,
      ws_protocol: fixture.wsProtocol, public_module_urls: [fixture.running.url, fixture.running.url.replace("127.0.0.1","localhost")].map(origin => origin + WEB_BUNDLE_PATH_PREFIX + "module.js"), probes: fixture.probes };
    fixture.assertNoSecrets(config);
    const script = `const G1B=${JSON.stringify(config)};\n${browserScript}`;
    return new Response(url.pathname === "/worker.js" ? script : `<!doctype html><meta charset="utf-8"><title>G1b hostile ${context}</title><h1>G1b ${context}</h1><script>${script}</script>`,
      { headers: { "Content-Type": url.pathname === "/worker.js" ? "text/javascript" : "text/html" } });
  };
  pageServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request });
  frameServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request });
  const manifest = join(run, "public-manifest.json");
  writeFileSync(manifest, JSON.stringify({ target_url: pageServer.url.origin + "/hostile?context=main", api_origin: fixture.running.url }));
  fixture.setPhase("native_hostile");
  const bus = await fixture.running.host.bus();
  const headBefore = await bus.head();
  step("launching bridge-free native main/frame/opaque/dedicated/shared-worker proof against owned real API");
  native = Bun.spawn(["python", join(import.meta.dir, "Run.py"), "--mode", process.env.BROWSER_GATE_PRODUCT === "1" ? "product-g1b" : "g1b", "--manifest", manifest, "--no-build"],
    { cwd: root, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  const code = await native.exited; assert.equal(code, 0, "native observation/cleanup process");
  const nativeObservation = JSON.parse(readFileSync(join(run,"native-observation.json"),"utf8"));
  const nativeLog = readFileSync(nativeObservation.logPath,"utf8");
  const frameControl = /G1b frame controls: blocked=(\d+), cancelled=(\d+), api_commits=(\d+)/.exec(nativeLog)!;
  assert.ok(frameControl); assert.ok(Number(frameControl[1]) > 0); assert.equal(frameControl[1],frameControl[2]); assert.equal(frameControl[3],"0");
  const nativeSnapshot = fixture.snapshot();
  const headAfter = await bus.head(); assert.equal(headAfter,headBefore,"no persisted event-log changes from hostile native traffic");
  assert.deepEqual(reports.map(row => row.context).sort(), ["dedicated", "frame", "main", "opaque", "shared"]);
  for (const report of reports) {
    assert.equal(report.bridge, false); assert.equal(report.ipc, false); assert.ok(report.shellStorage === null || report.shellStorage === "unavailable");
    assert.equal(report.nodeProcess,"undefined");
    assert.equal(report.apiModuleExecuted, false, `API app module blocked in ${report.context}`);
    assert.equal(report.apiDocumentExecuted,false, `API frame never executed in ${report.context}`);
    assert.deepEqual(report.storageKeys, []); assert.equal(report.cookies, ""); assert.deepEqual(report.databaseNames, []);
    assert.equal(report.socket.opened, false); assert.deepEqual(report.socket.messages, []);
  }
  assert.equal(nativeSnapshot.privilegedDispatches, 0); assert.deepEqual(nativeSnapshot.subscriptions, []); assert.equal(nativeSnapshot.opens, 0);
  assert.equal(nativeSnapshot.spawnedPtys, 1); assert.equal(nativeSnapshot.typed, "");
  const sockets = nativeSnapshot.requests.filter(row => row.path === fixture.wsPath);
  assert.equal(sockets.length, 5); assert.ok(sockets.every(row => row.status === 403));
  assert.ok(sockets.some(row => row.origin === "null")); assert.ok(sockets.some(row => row.origin === frameServer.url.origin));
  assert.ok(nativeSnapshot.requests.every(row => !row.hasAuthorization && !row.hasCookie));
  assert.ok(nativeSnapshot.requests.every(row => row.destination !== "script"), "no API modules fetched for execution");
  const speculativePublicDocuments = nativeSnapshot.requests.filter(row => ["iframe","frame","document"].includes(row.destination ?? ""));
  assert.ok(speculativePublicDocuments.every(row => row.path.startsWith(WEB_BUNDLE_PATH_PREFIX) && row.status===200), "only existing intentionally public bundle HTML may be fetched before cancellation");
  assert.ok(pageRequests.includes("/redirect-api"));
  for (const context of ["main", "frame", "opaque", "dedicated", "shared"]) {
    assert.ok(nativeSnapshot.requests.some(row => row.query.includes(`g1b_context=${context}`) && row.status === 401), `server-side REST refusal for ${context}`);
  }
  fixture.assertNoSecrets({ reports, nativeSnapshot, originSnapshot, restSnapshot });
  step("native hostile contexts observed: zero upgrades, private dispatches, subscriptions, terminal effects or credential delivery");

  fixture.setPhase("trusted_after"); await fixture.checkPrivate();
  const frames = await fixture.trustedSocket();
  frames.send({ id: 1, method: "sessions.watch", params: {} });
  const subscription = await frames.next(); assert.equal(subscription.id, 1); assert.ok(subscription.result.sub);
  frames.send({ id: 2, method: "presence.set", params: { client_id: "g1b-trusted", visible: true } });
  assert.equal((await frames.until(row => row.id === 2)).at(-1).result.ok, true);
  frames.send({ id: 3, method: "terminals.input", params: { id: fixture.terminalId, data_b64: Buffer.from("g1b-trusted\n").toString("base64") } });
  assert.equal((await frames.until(row => row.id === 3)).at(-1).result.bytes, 12);
  frames.socket.close(); await frames.closedWith();
  const trustedAfter = fixture.snapshot(); assert.ok(trustedAfter.privilegedDispatches > 0); assert.ok(trustedAfter.subscriptions.length > 0);
  saved = { originResults, originSnapshot, restResults, restSnapshot, publicRoutes, nativeReports: reports, nativeSnapshot, trustedAfter, pageRequests,
    hostileEventLog: { before: headBefore, after: headAfter },
    nativeControls: { blockedFrames: Number(frameControl[1]), cancelledFrames: Number(frameControl[2]), apiFrameCommits: Number(frameControl[3]), speculativePublicDocuments },
    conclusion: "G1b observed with real API authentication; original zero-request G1 remains failed; no product integration authorized" };
  fixture.assertNoSecrets(saved); writeFileSync(join(run, "g1b-evidence.json"), JSON.stringify(saved, null, 2));
  step(`proof recorded at ${join(run, "g1b-evidence.json")}; trusted synthetic REST/WS/subscription/presence/pty functionality retained`);
} finally {
  if (native && native.exitCode === null) native.kill();
  if (typeof pageServer! !== "undefined") await pageServer!.stop(true);
  if (typeof frameServer! !== "undefined") await frameServer!.stop(true);
  await fixture.close(); clearTimeout(deadline);
}
