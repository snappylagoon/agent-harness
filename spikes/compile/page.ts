// A browser-style client served at GET /: fetch and WebSocket from a page (what the Tauri webview does). The token is in the URL hash.
export const PAGE = `<!doctype html><meta charset=utf-8><title>spike</title><pre id=out>running</pre><script>
const token = location.hash.slice(1);
const out = [];
const log = (s) => { out.push(s); document.getElementById("out").textContent = out.join(" / "); };
const open = (cursor) => new Promise((res, rej) => {
  const ws = new WebSocket("ws://" + location.host + "/api/v1/harness/ws?cursor=" + cursor, ["bearer." + token]);
  const ev = [];
  ws.onmessage = (m) => ev.push(JSON.parse(m.data));
  ws.onopen = () => res({ ws, ev });
  ws.onerror = () => rej(new Error("ws error"));
});
const until = async (c) => { for (let i = 0; i < 200 && !c(); i++) await new Promise((r) => setTimeout(r, 25)); };
(async () => {
  const info = await fetch("/api/v1/harness/info", { headers: { authorization: "Bearer " + token } });
  log("fetch info " + info.status);
  const bad = await fetch("/api/v1/harness/info");
  log("fetch no token " + bad.status);
  const a = await open(0);
  await until(() => a.ev.length >= 3);
  const cursor = a.ev[2].seq; a.ws.close();
  for (let i = 0; i < 2; i++) await fetch("/api/v1/harness/emit", { method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify({ kind: "asleep", i }) });
  const b = await open(cursor);
  await until(() => b.ev.length >= 2);
  log("subprotocol " + b.ws.protocol.slice(0, 7));
  log("resumed " + b.ev.map((e) => e.seq).join(",") + " from cursor " + cursor);
  log("DONE");
  await fetch("/api/v1/harness/report", { method: "POST", headers: { authorization: "Bearer " + token }, body: out.join(" | ") });
})().catch((e) => { log("ERROR " + e.message); fetch("/api/v1/harness/report", { method: "POST", headers: { authorization: "Bearer " + token }, body: out.join(" | ") }); });
</script>`;
