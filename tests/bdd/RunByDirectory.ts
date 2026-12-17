// `bun run test:dirs`: every tests/<directory> in its own bun process, one after the other. One process over the whole tree does not finish in
// a bounded time on a loaded machine and loses its tally when it is cut; this prints a line per directory with the elapsed seconds and a
// summary at the end. A directory whose log does not grow for STALE_MS is stopped and reported as `STALE: <directory>`.
import { mkdirSync, readdirSync, statSync, createWriteStream } from "node:fs";
import { join } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

const STALE_MS = 2 * 60 * 1000;
const DIRECTORY_MS = 30 * 60 * 1000;
const LOG_DIR = process.env.TEST_DIRS_LOG ?? join(process.env.TEMP ?? "/tmp", `${HARNESS_NAME}-test-dirs`);
// The UI files are heavy and keep their own process, as in the `test` script.
const SOLO = ["tests/app/Ui.test.tsx", "tests/app/AutomationUi.test.tsx", "tests/app/AutomationHostUi.test.tsx", "tests/bdd/Fake.bdd.test.ts"];

type Outcome = { target: string; code: number; seconds: number; stale: boolean };

mkdirSync(LOG_DIR, { recursive: true });
const only = process.argv.slice(2);
const directories = readdirSync("tests").filter((name) => statSync(join("tests", name)).isDirectory()).map((name) => `tests/${name}`);
const targets = only.length > 0 ? only : [...directories, ...SOLO];
const ignore = `--path-ignore-patterns={${SOLO.join(",")}}`;
const started = Date.now();
const outcomes: Outcome[] = [];

for (const target of targets) {
  const begin = Date.now();
  const logPath = join(LOG_DIR, `${target.replaceAll("/", "_")}.log`);
  const log = createWriteStream(logPath);
  const args = SOLO.includes(target) ? ["test", target] : ["test", target, ignore];
  const child = Bun.spawn([process.execPath, ...args], { stdout: "pipe", stderr: "pipe" });
  let lastGrowth = Date.now();
  let stale = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      lastGrowth = Date.now();
      log.write(chunk);
    }
  };
  const watchdog = setInterval(() => {
    const quiet = Date.now() - lastGrowth > STALE_MS;
    if (quiet || Date.now() - begin > DIRECTORY_MS) {
      stale = true;
      console.log(`STALE: ${target}`);
      child.kill();
    }
  }, 5000);
  await Promise.all([pump(child.stdout), pump(child.stderr), child.exited]);
  clearInterval(watchdog);
  log.end();
  const seconds = Math.round((Date.now() - begin) / 1000);
  outcomes.push({ target, code: stale ? 124 : (child.exitCode ?? 1), seconds, stale });
  console.log(`${outcomes.length}/${targets.length} ${target} exit ${outcomes.at(-1)?.code} ${seconds}s (total ${Math.round((Date.now() - started) / 1000)}s) log ${logPath}`);
}

const failed = outcomes.filter((outcome) => outcome.code !== 0);
console.log(`done: ${outcomes.length - failed.length} passed, ${failed.length} failed: ${failed.map((outcome) => outcome.target).join(", ") || "none"}`);
process.exit(failed.length === 0 ? 0 : 1);
