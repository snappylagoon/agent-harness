import { afterEach, expect, test } from "bun:test";
import { SELF_EDIT_DISCOVERY_CAPABILITY_HEADER, SelfEditDiscoveryPrivatePath } from "@agent-harness/api";
import { SelfEditPhase as P } from "@agent-harness/core";
import { bindDriverDiscoveryTransport, SelfEditTransportFailure as F } from "../../scripts/selfedit/DriverTransport";
import { capabilityCurrency, capabilityRefOf, createCapabilityRevocation, isCurrent, registrationDigestOf, SelfEditCapabilityCurrency as C } from "../../scripts/selfedit/DriverCapability";
import { discoveryPortsFromTransport } from "../../scripts/selfedit/DriverEntry";

const capability = "b".repeat(64), servers: { stop(force?: boolean): unknown }[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(true); });
const wireHint = (jobId: string, revision = 0) => ({ job_id: jobId, session_id: `s-${jobId}`, attempt: 1, revision, phase: P.Requested });
function serve(handler: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler }); servers.push(server);
  return `http://127.0.0.1:${server.port}`;
}
const bind = (endpoint: string, extra: { fetch?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {}) => bindDriverDiscoveryTransport({ endpoint, capability, signal: new AbortController().signal, ...extra });
const scanInput = (afterJobId: string | null = null) => ({ afterJobId, limit: 100, signal: new AbortController().signal });
const ndjson = (...frames: unknown[]) => new Response(frames.map(f => `${typeof f === "string" ? f : JSON.stringify(f)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });

test("scan sends the fixed header and exact body, and converts the snake_case page to the core shape", async () => {
  let seen: { path: string; header: string | null; body: unknown; cookie: string | null; auth: string | null } | undefined;
  const url = serve(async request => { seen = { path: new URL(request.url).pathname, header: request.headers.get(SELF_EDIT_DISCOVERY_CAPABILITY_HEADER), body: await request.json(), cookie: request.headers.get("cookie"), auth: request.headers.get("authorization") };
    return Response.json({ jobs: [wireHint("j1", 2)], next_job_id: "j1", complete: false, cursor: 7 }); });
  const page = await bind(url).scan(scanInput("j0"));
  expect(page).toEqual({ jobs: [{ jobId: "j1", sessionId: "s-j1", attempt: 1, revision: 2, phase: P.Requested }], nextJobId: "j1", complete: false, cursor: 7 });
  expect(seen).toEqual({ path: SelfEditDiscoveryPrivatePath.Scan, header: capability, body: { after_job_id: "j0", limit: 100 }, cookie: null, auth: null });
});

test.each([
  ["http://localhost:1", F.Endpoint], ["http://10.0.0.1:1", F.Endpoint], ["https://127.0.0.1:1", F.Endpoint], ["http://127.0.0.1:1/x", F.Endpoint],
  ["http://u:p@127.0.0.1:1", F.Endpoint], ["http://127.0.0.1:1/?a=1", F.Endpoint], ["not a url", F.Endpoint],
])("endpoint %s is refused", (endpoint, code) => { expect(() => bind(endpoint)).toThrow(code); });

test("ipv6 loopback is accepted and a malformed capability is refused without echoing it", () => {
  expect(() => bind("http://[::1]:1")).not.toThrow();
  const bad = "Z".repeat(10);
  try { bindDriverDiscoveryTransport({ endpoint: "http://127.0.0.1:1", capability: bad, signal: new AbortController().signal }); expect.unreachable(); }
  catch (error) { expect((error as Error).message).toBe(F.Capability); expect((error as Error).message).not.toContain(bad); }
});

test.each([
  ["403", () => new Response(null, { status: 403 }), F.Refused],
  ["redirect", () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1:9/" } }), F.Refused],
  ["not json", () => new Response("nope"), F.Malformed],
  ["unknown field", () => Response.json({ jobs: [], next_job_id: null, complete: true, cursor: 1, extra: 1 }), F.Malformed],
  ["bad phase", () => Response.json({ jobs: [{ ...wireHint("j"), phase: "bogus" }], next_job_id: null, complete: true, cursor: 1 }), F.Malformed],
  ["complete with cursor", () => Response.json({ jobs: [], next_job_id: "j", complete: true, cursor: 1 }), F.Malformed],
  ["oversize", () => new Response("x".repeat(128 * 1024 + 1)), F.Bounds],
])("scan failure: %s", async (_name, respond, code) => {
  const url = serve(respond);
  const error = await bind(url).scan(scanInput()).then(() => null, (e: Error) => e);
  expect(error?.message).toBe(code);
  expect(error?.message).not.toContain(capability);
});

test("scan times out per request and an unreachable server is an unavailable failure", async () => {
  const slow = serve(async () => { await Bun.sleep(500); return Response.json({}); });
  expect((await bind(slow, { timeoutMs: 50 }).scan(scanInput()).catch((e: Error) => e) as Error).message).toBe(F.Unavailable);
  const thrower = (async () => { throw new Error(`boom ${capability}`); }) as unknown as typeof fetch;
  expect((await bind("http://127.0.0.1:1", { fetch: thrower }).scan(scanInput()).catch((e: Error) => e) as Error).message).toBe(F.Unavailable);
});

test("events convert frames, pass gap objects through, and send exactly {after}", async () => {
  let body: unknown;
  const url = serve(async request => { body = await request.json(); return ndjson({ cursor: 5, job: wireHint("j1", 1) }, { kind: "gap", floor: 3, head: 9 }); });
  const seen: unknown[] = [];
  for await (const value of bind(url).subscribe({ after: 4, signal: new AbortController().signal })) seen.push(value);
  expect(body).toEqual({ after: 4 });
  expect(seen).toEqual([{ cursor: 5, job: { jobId: "j1", sessionId: "s-j1", attempt: 1, revision: 1, phase: P.Requested } }, { kind: "gap", floor: 3, head: 9 }]);
});

test.each([
  ["garbage line", () => ndjson("{nope")], ["unknown field", () => ndjson({ cursor: 1, job: wireHint("j"), extra: 1 })],
  ["oversize frame", () => ndjson({ cursor: 1, job: { ...wireHint("j"), session_id: "x".repeat(5000) } })], ["403", () => new Response(null, { status: 403 })],
])("events failure: %s", async (_name, respond) => {
  const url = serve(respond);
  const error = await (async () => { for await (const _ of bind(url).subscribe({ after: 0, signal: new AbortController().signal })) { /* drain */ } })().then(() => null, (e: Error) => e);
  expect(error?.message.startsWith("driver_transport_")).toBe(true);
  expect(error?.message).not.toContain(capability);
});

test("abort closes the stream cleanly: the server sees the disconnect and the iterator ends without error", async () => {
  let closed: () => void = () => undefined; const disconnected = new Promise<void>(resolve => { closed = resolve; });
  const url = serve(request => { const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify({ cursor: 1, job: wireHint("j") }) + "\n")); request.signal.addEventListener("abort", () => closed()); } });
    return new Response(stream); });
  const stop = new AbortController(), iterator = bind(url).subscribe({ after: 0, signal: stop.signal })[Symbol.asyncIterator]();
  expect((await iterator.next()).done).toBe(false);
  const pending = iterator.next(); stop.abort();
  expect((await pending).done).toBe(true);
  await Promise.race([disconnected, Bun.sleep(3000).then(() => { throw new Error("no disconnect"); })]);
});

test("the revocation signal bound as the transport signal aborts pending delivery", async () => {
  const url = serve(() => new Response(new ReadableStream<Uint8Array>({ start() { /* never delivers */ } })));
  const revocation = createCapabilityRevocation(), own = new AbortController();
  const ports = discoveryPortsFromTransport({ endpoint: url, capability, signal: revocation.signal });
  const pending = ports.subscribe({ after: 0, signal: own.signal })[Symbol.asyncIterator]().next();
  await Bun.sleep(50); revocation.revoke();
  expect((await pending).done).toBe(true);
  expect(revocation.revoked).toBe(true);
});

const registration = { scopeId: "c".repeat(64), capability, generation: 2, tenant: "default" };
const installed = { scopeId: "c".repeat(64), generation: 2, capabilityRef: capabilityRefOf(capability), registrationDigest: registrationDigestOf(registration) };
const receipt = { ...installed, expiresAt: 1000 };
test.each([
  ["current", receipt, installed, false, 999, C.Current], ["expired at the boundary", receipt, installed, false, 1000, C.Expired],
  ["revoked wins", receipt, installed, true, 1, C.Revoked], ["nothing installed", receipt, null, false, 1, C.Missing],
  ["malformed receipt", { ...receipt, extra: 1 }, installed, false, 1, C.Missing],
  ["other generation", { ...receipt, generation: 3 }, installed, false, 1, C.Mismatch], ["other scope", { ...receipt, scopeId: "d".repeat(64) }, installed, false, 1, C.Mismatch],
  ["other digest", { ...receipt, registrationDigest: "e".repeat(64) }, installed, false, 1, C.Mismatch], ["other capability", { ...receipt, capabilityRef: capabilityRefOf("a".repeat(64)) }, installed, false, 1, C.Mismatch],
])("capability currency: %s", (_name, rec, inst, revoked, now, expected) => {
  expect(capabilityCurrency({ receipt: rec, installed: inst, revoked, now })).toBe(expected);
  expect(isCurrent({ receipt: rec, installed: inst, revoked, now })).toBe(expected === C.Current);
});

test("the capability reference and registration digest never contain the secret and ignore the secret itself", () => {
  expect(installed.capabilityRef).not.toContain(capability);
  expect(registrationDigestOf({ ...registration, capability: "f".repeat(64) })).toBe(installed.registrationDigest);
});
