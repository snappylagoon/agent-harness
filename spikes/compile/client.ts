// Spike 3 client: starts the server program, checks the token, REST, the WebSocket with a cursor, a sleeping-client reconnect that
// resumes from its cursor, and the three ways to stop it.
//   bun client.ts <exe, or "bun server.ts"> [--shutdown-modes]
const command = (process.argv[2] ?? "").split(" ");
const TOKEN = "spike-token-" + crypto.randomUUID();
const deadline = setTimeout(() => { console.log("STALE: client check ran over 90 s"); process.exit(3); }, 90_000);
let failed = 0;
const check = (name: string, ok: boolean, detail = ""): void => { if (!ok) failed++; console.log(ok ? "PASS" : "FAIL", name, detail); };

async function start(): Promise<{ proc: ReturnType<typeof Bun.spawn>; base: string; lines: string[]; startMs: number; ready: any }> {
  const t = performance.now();
  const proc = Bun.spawn(command, { env: { ...process.env, SPIKE_TOKEN: TOKEN, SPIKE_MAX_SECONDS: "60" }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const lines: string[] = [];
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let base = "";
  let ready: any;
  const until = performance.now() + 20_000;
  while (performance.now() < until && (base === "" || ready === undefined)) {
    const { value, done } = await Promise.race([reader.read(), Bun.sleep(1000).then(() => ({ value: undefined, done: false }))]);
    if (done) break;
    if (value) buffer += decoder.decode(value);
    for (const line of buffer.split("\n").slice(0, -1)) { lines.push(line); try { const j = JSON.parse(line); if (j.event === "listening") base = j.url; if (j.event === "ready") ready = j; } catch {} }
    buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
  }
  // keep draining stdout so the child never blocks on a full pipe
  void (async () => { for (;;) { const { value, done } = await reader.read(); if (done) return; for (const l of decoder.decode(value).split("\n")) if (l) lines.push(l); } })();
  if (base === "") throw new Error("STALE: server did not print its URL in 20 s; " + lines.join("|"));
  return { proc, base, lines, startMs: Math.round(performance.now() - t), ready };
}

function socket(base: string, cursor: number, token = TOKEN): Promise<{ ws: WebSocket; events: any[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(base.replace("http", "ws") + `/api/v1/harness/ws?cursor=${cursor}`, ["bearer." + token]);
    const events: any[] = [];
    ws.onmessage = (m) => events.push(JSON.parse(String(m.data)));
    ws.onopen = () => resolve({ ws, events });
    ws.onerror = () => reject(new Error("ws error"));
    setTimeout(() => reject(new Error("STALE: ws open")), 8000);
  });
}
const waitFor = async (what: string, cond: () => boolean, ms = 8000): Promise<void> => {
  const until = performance.now() + ms;
  while (!cond()) { if (performance.now() > until) throw new Error("STALE: " + what); await Bun.sleep(25); }
};

const s = await start();
console.log(JSON.stringify({ startToListeningMs: s.startMs, ready: s.ready }));
const auth = { authorization: "Bearer " + TOKEN };
check("healthz open", (await fetch(s.base + "/healthz")).status === 200);
check("info without token is 401", (await fetch(s.base + "/api/v1/harness/info")).status === 401);
check("info with a wrong token (same length) is 401", (await fetch(s.base + "/api/v1/harness/info", { headers: { authorization: "Bearer " + "x".repeat(TOKEN.length) } })).status === 401);
check("info with the token", (await fetch(s.base + "/api/v1/harness/info", { headers: auth })).status === 200);
check("ws with a wrong token is refused", await socket(s.base, 0, "nope").then(() => false, () => true));

// stream, then the client "sleeps": close the socket, let the server emit more, reconnect with the cursor
const a = await socket(s.base, 0);
await waitFor("3 events", () => a.events.length >= 3);
const cursor = a.events[2].seq;
a.ws.close();
await Bun.sleep(300);
for (let i = 0; i < 4; i++) await fetch(s.base + "/api/v1/harness/emit", { method: "POST", headers: auth, body: JSON.stringify({ kind: "while-asleep", i }) });
const b = await socket(s.base, cursor);
await waitFor("resume", () => b.events.length >= 3);
await Bun.sleep(200);
const seqs = b.events.map((e) => e.seq);
check("reconnect resumes after the cursor", seqs[0] === cursor + 1 && seqs.every((q, i) => i === 0 || q === seqs[i - 1]! + 1), `cursor ${cursor}, got ${seqs.join(",")}`);
await fetch(s.base + "/api/v1/harness/emit", { method: "POST", headers: auth, body: JSON.stringify({ kind: "live" }) });
await waitFor("live event", () => b.events.some((e) => e.data.kind === "live"));
check("a live event arrives after the replay", true);
b.ws.close();

if (process.argv.includes("--shutdown-modes")) {
  // 1. stdin close
  s.proc.stdin.end();
  const t1 = performance.now();
  await Promise.race([s.proc.exited, Bun.sleep(8000)]);
  check("stdin close stops the server", s.proc.exitCode === 0, `exit ${s.proc.exitCode} in ${Math.round(performance.now() - t1)}ms, said ${s.lines.filter((l) => l.includes("shutdown")).join("")}`);
  // 2. REST
  const r = await start();
  await fetch(r.base + "/api/v1/harness/shutdown", { method: "POST", headers: auth });
  await Promise.race([r.proc.exited, Bun.sleep(8000)]);
  check("POST /api/v1/harness/shutdown stops the server", r.proc.exitCode === 0, `exit ${r.proc.exitCode}, said ${r.lines.filter((l) => l.includes("shutdown")).join("")}`);
  // 3. signals
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    const g = await start();
    g.proc.kill(sig);
    const t3 = performance.now();
    const code = await Promise.race([g.proc.exited, Bun.sleep(8000).then(() => "still running after 8 s")]);
    const clean = g.lines.some((l) => l.includes('"shutdown"'));
    console.log(clean ? "PASS" : "INFO", `${sig}: exited ${code} signalCode ${g.proc.signalCode} after ${Math.round(performance.now() - t3)}ms, clean shutdown line ${clean}`);
  }
} else {
  s.proc.kill();
  await s.proc.exited;
}
clearTimeout(deadline);
console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
