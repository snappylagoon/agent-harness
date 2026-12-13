// Spike 4 check: start the sidecar, run a turn, attach a generated docx and PDF (the extractors run in Workers), read the state back.
//   bun sidecar-check.ts <exe, or "bun sidecar.ts">
import { docx, para, pdf, pdfText } from "../../tests/extractors/Fixtures";

const command = (process.argv[2] ?? "").split(" ");
const token = "sidecar-" + crypto.randomUUID();
const t0 = performance.now();
const proc = Bun.spawn(command, { env: { ...process.env, SPIKE_TOKEN: token, SPIKE_MAX_SECONDS: "90" }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
const reader = proc.stdout.getReader();
const decoder = new TextDecoder();
let text = "";
const limit = performance.now() + 90_000;
while (!(text.includes("listening") && text.includes("ready")) && performance.now() < limit) {
  const got = await Promise.race([reader.read(), Bun.sleep(1000).then(() => undefined)]);
  if (got?.done) break;
  if (got?.value) text += decoder.decode(got.value);
}
if (!text.includes("ready")) {
  console.log("STALE: sidecar not ready in 30 s", text);
  proc.kill();
  process.exit(3);
}
const startMs = Math.round(performance.now() - t0);
const lines = text.split("\n");
const base = JSON.parse(lines.find((l) => l.includes("listening"))!).url;
const ready = JSON.parse(lines.find((l) => l.includes('"ready"'))!);
console.log(JSON.stringify({ startToReadyMs: startMs, ready, plugins: lines.filter((l) => l.startsWith("plugin")) }));
void (async () => {
  for (;;) {
    const { done } = await reader.read();
    if (done) return;
  }
})();
const auth = { authorization: "Bearer " + token };
let failed = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) failed++;
  console.log(ok ? "PASS" : "FAIL", name, detail);
};

check("healthz", (await fetch(base + "/healthz")).ok);
check("turn without a token is 401", (await fetch(base + "/api/v1/harness/turn", { method: "POST", body: "{}" })).status === 401);
const ws = new WebSocket(base.replace("http", "ws") + "/api/v1/harness/ws?cursor=0", ["bearer." + token]);
const events: any[] = [];
ws.onmessage = (m) => events.push(JSON.parse(String(m.data)));
await Bun.sleep(300);
const tt = performance.now();
const turn = await (await fetch(base + "/api/v1/harness/turn", { method: "POST", headers: auth, body: JSON.stringify({ message: "Hi" }) })).json();
check("a scripted turn ends final_answer", turn.state === "final_answer", `${Math.round(performance.now() - tt)}ms`);
const files: [string, string, Uint8Array][] = [
  ["a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx(para("Pelicans fly south"))],
  ["b.pdf", "application/pdf", pdf([[pdfText(72, 700, "Hello from a PDF page")]])],
];
for (const [name, type, bytes] of files) {
  const t = performance.now();
  const res = await (await fetch(`${base}/api/v1/harness/attach?name=${name}&type=${encodeURIComponent(type)}`, { method: "POST", headers: auth, body: bytes })).json();
  const after = res.after ?? {};
  const detail = { was: res.attached, now: after.ingestState, units: after.unitCount, error: after.ingestError, extractor: after.extractor };
  check(`${name} is extracted`, after.ingestState === "ready" && (after.unitCount ?? 0) >= 1, `${JSON.stringify(detail)} ${Math.round(performance.now() - t)}ms`);
}
await Bun.sleep(300);
check("the feed carried the events", events.length >= 3, `${events.length} events`);
ws.close();
console.log(JSON.stringify({ info: await (await fetch(base + "/api/v1/harness/info", { headers: auth })).json() }));
proc.stdin.end();
await Promise.race([proc.exited, Bun.sleep(8000)]);
check("stdin close ends the sidecar", proc.exitCode === 0, `exit ${proc.exitCode}`);
if (proc.exitCode === null) proc.kill();
console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
