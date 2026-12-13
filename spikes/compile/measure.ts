// Run a program N times from a neutral working folder; print size, wall time (first = cold, median of the rest = warm), and the last
// JSON line the program printed (it reports its own rss/heap/ready times).
//   bun measure.ts <exe or "bun file.ts"> [runs=7]
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const command = (process.argv[2] ?? "").split(" ");
const runs = Number(process.argv[3] ?? 7);
const cwd = process.env.MEASURE_CWD ?? mkdtempSync(join(tmpdir(), "measure-"));
const times: number[] = [];
let last = "";
for (let i = 0; i < runs; i++) {
  const t = performance.now();
  const p = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  times.push(Math.round(performance.now() - t));
  const out = p.stdout.toString().trim().split("\n");
  last = out[out.length - 1] ?? "";
  if (p.exitCode !== 0) { console.log("FAILED exit", p.exitCode, p.stderr.toString().slice(0, 300)); break; }
}
const rest = times.slice(1).sort((a, b) => a - b);
const size = command.length === 1 ? Math.round(statSync(command[0]!).size / 1048576) : undefined;
console.log(JSON.stringify({ command: command.join(" "), sizeMB: size, coldMs: times[0], warmMedianMs: rest[Math.floor(rest.length / 2)], all: times, last }));
if (!process.env.MEASURE_CWD) try { rmSync(cwd, { recursive: true, force: true }); } catch {}
