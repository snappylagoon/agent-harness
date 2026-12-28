// Throwaway. Front (stable port) -> backend (Serve.ts startServing, restartable).
// Measures: new call held while backend is down; in-flight call when backend dies; SDK client timeout.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startServing, type AiServedTools } from "../../packages/agent/src/tools/Serve";

const t0 = Date.now(); const s = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";
const log = (m: string) => console.log(`[${s()}] ${m}`);
const tool = { name: "slow", description: "slow", inputSchema: { type: "object", properties: { ms: { type: "number" } } } } as any;
let backend: AiServedTools | null = null;
let backendUrl = ""; let backendToken = "";
const call = async (_t: string, a: any) => { await Bun.sleep(Number(a.ms ?? 0)); return { kind: "completed", output: "done" } as any; };
async function startBackend() { backend = await startServing({ name: "spike", tools: [tool], call }); const c = backend.endpoint.config.mcpServers.spike!; backendUrl = c.url; backendToken = c.headers.Authorization!; }
async function stopBackend() { await backend!.stop(); backend = null; }

const HOLD_MAX = 200_000;
const front = Bun.serve({
  hostname: "127.0.0.1", port: 0, idleTimeout: 255,
  async fetch(req) {
    const body = await req.text();
    const start = Date.now();
    while (Date.now() - start < HOLD_MAX) {
      if (backend) {
        try {
          // front owns the stable token; it swaps in the backend's token
          const r = await fetch(backendUrl, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: backendToken }, body });
          return new Response(await r.text(), { status: r.status, headers: { "content-type": r.headers.get("content-type") ?? "application/json" } });
        } catch (e) {
          // connection dropped after the request was sent: may have run -> never replay
          const id = JSON.parse(body).id;
          return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "interrupted: engine restarted; not repeated" }], isError: true } });
        }
      }
      await Bun.sleep(100);
    }
    return new Response("hold limit", { status: 504 });
  },
});
const url = new URL(`http://127.0.0.1:${front.port}/mcp`);
async function client(timeout?: number) {
  const c = new Client({ name: "spike", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(url));
  return { c, call: (ms: number) => c.callTool({ name: "slow", arguments: { ms } }, undefined, timeout ? { timeout } : undefined) };
}
const mode = process.argv[2] ?? "quick";
const DOWN_MS = Number(process.env.DOWN_MS ?? 75000);
await startBackend();
try {
  if (mode === "quick") {
    const a = await client();
    log("baseline " + JSON.stringify((await a.call(100)).content));
    // 1: backend restarts (down 6 s) while no call is in flight; call issued during the gap
    await stopBackend(); log("backend stopped");
    setTimeout(async () => { await startBackend(); log("backend restarted (new port + token)"); }, 6000);
    const t = Date.now(); const r = await a.call(100);
    log(`held new call ok after ${Date.now() - t} ms: ${JSON.stringify(r.content)}`);
    // 2: call in flight when backend dies
    const inflight = a.call(10_000).then((r) => log("in-flight result " + JSON.stringify(r)), (e) => log("in-flight error " + e));
    await Bun.sleep(500); await stopBackend(); log("backend killed mid-call");
    await inflight; await startBackend();
  }
  if (mode === "timeout") {
    const dflt = await client(); const raised = await client(120_000);
    await stopBackend(); log(`backend down for ${DOWN_MS} ms`);
    setTimeout(async () => { await startBackend(); log("backend back"); }, DOWN_MS);
    const run = (n: string, p: Promise<any>) => p.then((r) => log(`${n}: ok ${JSON.stringify(r.content)}`), (e) => log(`${n}: ERROR ${e?.code} ${e?.message}`));
    await Promise.all([run("default-timeout", dflt.call(10)), run("raised-120s", raised.call(10))]);
  }
} finally { front.stop(true); if (backend) await stopBackend(); }
