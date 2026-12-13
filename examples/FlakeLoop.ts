import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Run the test suite N times, optionally several runs at once and under artificial CPU load, and print which tests failed and how
// often. A test that fails some runs and passes the others is a flake; docs/TESTING.md ("Timing sensitivity") says what to do next.
//   bun examples/FlakeLoop.ts [--runs 5] [--parallel 1] [--load 0] [--logs <dir>] [-- <bun test arguments>]
// --parallel P  P loops of N runs at once (P x N runs in all): several `bun test` processes share the machine, as in CI
// --load T      T busy threads for the duration of the loop (about the number of cores makes the machine feel full)
// --logs <dir>  where each run's full output goes (default: a folder under the system temp folder); the failing runs are the ones to read
// After `--` come the arguments of `bun test`, for example `tests/sessions --rerun-each 5` or `-t "two processes"`.
const argv = process.argv.slice(2);
const split = argv.indexOf("--");
const own = split === -1 ? argv : argv.slice(0, split);
const testArgs = split === -1 ? [] : argv.slice(split + 1);

function option(name: string, fallback: string): string {
  const at = own.indexOf(`--${name}`);
  return at === -1 ? fallback : (own[at + 1] ?? fallback);
}
const runs = Number(option("runs", "5"));
const parallel = Number(option("parallel", "1"));
const load = Number(option("load", "0"));
const logs = option("logs", join(tmpdir(), `flake-loop-${Date.now()}`));
mkdirSync(logs, { recursive: true });

// `bun test` prints "(fail) <describe> > <test> [<ms>]" for each failed test, and "(pass) ..." only on a terminal.
const FAILED = /^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/;

const burners: Worker[] = [];
for (let thread = 0; thread < load; thread += 1) {
  burners.push(new Worker("data:text/javascript,while(true){Math.sqrt(Math.random())}"));
}

type Outcome = { readonly run: string; readonly exitCode: number; readonly failed: readonly string[]; readonly summary: string; readonly log: string };

async function once(run: string): Promise<Outcome> {
  const child = Bun.spawn(["bun", "test", ...testArgs], { stdout: "pipe", stderr: "pipe" });
  const [out, err, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const text = `${out}\n${err}`;
  const log = join(logs, `run-${run}.log`);
  writeFileSync(log, text);
  const failed = [...new Set(text.split(/\r?\n/).flatMap((line) => FAILED.exec(line)?.[1] ?? []))];
  const summary = (/^\s*(\d+) pass/m.exec(text)?.[0] ?? "").trim() + " " + (/^\s*(\d+) fail/m.exec(text)?.[0] ?? "").trim();
  console.log(`run ${run}: exit ${exitCode}, ${summary.trim() || "no summary"}${failed.length === 0 ? "" : `, FAILED: ${failed.length}`}`);
  return { run, exitCode, failed, summary, log };
}

const lane = async (name: number): Promise<Outcome[]> => {
  const done: Outcome[] = [];
  for (let run = 1; run <= runs; run += 1) {
    done.push(await once(`${name}.${run}`));
  }
  return done;
};

console.log(`${parallel * runs} runs (${parallel} at a time x ${runs}), load ${load} threads, bun test ${testArgs.join(" ")}\nlogs: ${logs}`);
const outcomes = (await Promise.all(Array.from({ length: parallel }, (_, lane_) => lane(lane_ + 1)))).flat();
for (const burner of burners) {
  burner.terminate();
}

const counts = new Map<string, number>();
for (const outcome of outcomes) {
  for (const name of outcome.failed) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
}
const bad = outcomes.filter((outcome) => outcome.exitCode !== 0);
console.log(`\n${outcomes.length - bad.length} of ${outcomes.length} runs clean`);
if (counts.size > 0) {
  console.log("\nfailing tests (failures / runs):");
  for (const [name, count] of [...counts].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${count}/${outcomes.length}  ${name}`);
  }
}
for (const outcome of bad.filter((one) => one.failed.length === 0)) {
  console.log(`\nrun ${outcome.run} exited ${outcome.exitCode} with no "(fail)" line (a crash, a timeout of the whole run, or a failure outside a test): read ${outcome.log}`);
}
process.exit(bad.length === 0 ? 0 : 1);
