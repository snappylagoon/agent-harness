import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openStorage } from "@agent-harness/storage/Storage";

// Two OS processes on one file, measured: bun tests/db/ProcessBench.ts <libsql|sqlite> <deferred|immediate|default> <rounds>
const [database = "libsql", mode = "default", rounds = "150"] = process.argv.slice(2);
const url = `${database}:${join(mkdtempSync(join(tmpdir(), "pbench-")), "p.db").replaceAll("\\", "/")}`;
const setup = await openStorage(url);
await setup.createSchema();
await setup.close();
const started = performance.now();
const run = async (who: string): Promise<unknown> => {
  const child = Bun.spawn(["bun", join(import.meta.dir, "MultiProcessWorker.ts"), url, mode, rounds, who], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) {
    return { who, code, err: err.slice(0, 300) };
  }
  const report = JSON.parse(out.trim().split("\n").at(-1)!) as { who: string; committed: string[]; errors: unknown };
  return { who, committed: report.committed.length, errors: report.errors };
};
const reports = await Promise.all([run("a"), run("b")]);
console.log(JSON.stringify({ database, mode, rounds: Number(rounds), totalMs: Math.round(performance.now() - started), reports }));
