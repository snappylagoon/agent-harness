// Open the page in headless Edge (Chromium, the engine WebView2 runs) against the server program and print what the page reported.
//   bun browser.ts <exe, or "bun server.ts">
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const command = (process.argv[2] ?? "").split(" ");
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const token = "browser-" + crypto.randomUUID();
const server = Bun.spawn(command, { env: { ...process.env, SPIKE_TOKEN: token, SPIKE_MAX_SECONDS: "60" }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
const reader = server.stdout.getReader();
const decoder = new TextDecoder();
let text = "";
const read = async (): Promise<void> => {
  const got = await Promise.race([reader.read(), Bun.sleep(1000).then(() => undefined)]);
  if (got?.value) text += decoder.decode(got.value);
};
const limit = performance.now() + 15_000;
while (!text.includes("listening") && performance.now() < limit) await read();
const url = JSON.parse(text.split("\n").find((l) => l.includes("listening"))!).url;
const profile = mkdtempSync(tmpdir() + "/spike-edge-");
const edge = Bun.spawn([EDGE, "--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, `${url}/#${token}`], { stdout: "ignore", stderr: "ignore", timeout: 40_000 });
const limit2 = performance.now() + 30_000;
while (!text.includes('"report"') && performance.now() < limit2) await read();
console.log(text.split("\n").find((l) => l.includes('"report"')) ?? "STALE: the page never reported");
edge.kill();
server.stdin.end();
await Promise.race([server.exited, Bun.sleep(5000)]);
server.kill();
await Bun.sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch {}
