// Spike 3: the standalone server. The token comes from SPIKE_TOKEN. It emits 5 events at start, 200 ms apart, then waits.
//   SPIKE_TOKEN=secret bun server.ts
const token = process.env.SPIKE_TOKEN;
if (!token) throw new Error("SPIKE_TOKEN is required");
import { startServer } from "./serve";
import { PAGE } from "./page";

const started = performance.now();
const { emit } = startServer({ token, page: PAGE, routes: { "POST /api/v1/harness/report": async (req) => { console.log(JSON.stringify({ event: "report", text: await req.text() })); return Response.json({ ok: true }); } } });
let n = 0;
const timer = setInterval(() => {
  emit({ kind: "tick", n: ++n });
  if (n >= 5) clearInterval(timer);
}, 200);
console.log(JSON.stringify({ event: "ready", readyMs: Math.round(performance.now() - started), rssMB: Math.round(process.memoryUsage().rss / 1048576) }));
