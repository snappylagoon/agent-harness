// Each wave gets a new worker so all DB handles close before verification and cleanup.
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { appendFile, mkdir, readFile, truncate, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { defaultRunningSubagents, raiseHostLimits } from "@agent-harness/agent/Slots";
import { tool } from "@agent-harness/agent/tools/Local";
import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { GitPriority } from "@agent-harness/plugin-projects/GitScheduler";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { AiPermissionMode } from "@agent-harness/agent/tools/Permissions";
import { runGitAsync } from "@agent-harness/plugin-projects/GitAsync";

async function wave(root: string, count: number) {
  const { answer, ann, delegateAgent, ScriptedGenerator, toolCall } = await import("../../tests/sessions/SubAgentSupport");
  const { generate } = await import("@agent-harness/sessions/services/SessionGeneration");
  const approvals = process.env.WAVE_APPROVALS === "1";
  const { listPendingApprovals, answerApproval } = await import("@agent-harness/sessions/services/SessionApprovals");
  const { listJobs } = await import("@agent-harness/sessions/services/SessionJobs");
  if (count > defaultRunningSubagents()) raiseHostLimits({ maxLiveSubagentsPerTree: count });
  const repo = join(root, "repo");
  await mkdir(repo);
  const git = (...args: string[]) => runGitAsync(args, repo, { queueTimeoutMs: 90000 });
  await git("init", "--quiet");
  await git("config", "core.autocrlf", "false");
  const entered = new Set<number>();
  const errors: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let done = 0, readyMs = 0;
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const beat = setInterval(() => console.log({ count, entered: entered.size, done, elapsed: elapsed() }), 10000);
  const edit = tool({
    name: "edit_fixture",
    description: "Exercise the temporary checkout.",
    access: AiToolAccess.Write,
    input: z.object({ id: z.number().int().min(0).max(count - 1) }),
    // Includes waiting for every sibling at the barrier and all five Git commands.
    timeoutSeconds: 240,
    async run({ id }, { signal }) {
      const command = (...args: string[]) => runGitAsync(args, repo, { signal, queueTimeoutMs: 90000 });
      if (entered.has(id)) { errors.push("duplicate edit"); throw Error("duplicate edit"); }
      entered.add(id);
      if (entered.size === count) { readyMs = elapsed(); release(); }
      await gate;
      signal.throwIfAborted();
      try {
        const name = "child-" + id + ".txt";
        const path = join(repo, name);
        const value = "original-" + id;
        await writeFile(path, value, { flag: "wx" });
        await appendFile(path, "-added");
        await command("add", "--", name);
        if (await command("show", ":" + name) !== value + "-added") throw Error("bad staged content");
        await truncate(path, value.length);
        if (await readFile(path, "utf8") !== value) throw Error("bad truncation");
        await command("add", "--", name);
        if (await command("show", ":" + name) !== value) throw Error("bad restage");
        await unlink(path);
        await command("add", "-u", "--", name);
        done++;
        return { id };
      } catch (error) {
        errors.push(String(error));
        throw error;
      }
    },
  });
  const tasks = Array.from({ length: count }, (_, id) => toolCall("explorer", { id: "c" + id, input: { task: "edit " + id } }));
  const first = tasks[0]!;
  const batch = { ...first, message: { ...first.message, content: tasks.flatMap(t => t.message.content) } };
  const child = new ScriptedGenerator(...tasks.map((_, id) => toolCall(edit.name, { input: { id } })), ...tasks.map(() => answer("done")));
  const { configureHostLog, flushHostLog, HostLogKind, HostLogLevel } = await import("@agent-harness/core/HostLog");
  configureHostLog({ dir: root, minLevel: HostLogLevel.Warn });
  const { openStorage } = await import("@agent-harness/storage/Storage");
  const { lazyUnit } = await import("@agent-harness/storage/LazyUnit");
  const { seedSession, sourceOf, START } = await import("../../tests/sessions/ServicesCSupport");
  const { createSessionEnv } = await import("@agent-harness/sessions/services/Support");
  const { ManualClock } = await import("@agent-harness/core/Clock");
  const clock = new ManualClock(START);
  const storage = await openStorage(process.env.STORAGE_URL + "/wave.db", { clock });
  await storage.createSchema();
  const uow = await storage.unitOfWork("lead");
  const { session } = await seedSession(uow, { ownerId: ann.id });
  await uow.commit();
  const env = createSessionEnv({
    clock, uow, heartbeatSeconds: 0,
    openAssignmentUnit: () => lazyUnit(storage.unitOfWork("child")),
    agents: sourceOf(new ScriptedGenerator(batch, answer("started")), { clock, delegates: [{
      name: "explorer", description: "probe", background: true, maxRunning: defaultRunningSubagents(),
      agent: delegateAgent("explorer", child, { tools: [edit], ...(approvals ? {} : { settings: { permissions: { mode: AiPermissionMode.Bypass } } }) }),
    }] }),
  });
  const delays: number[] = [];
  const statusMs: number[] = [];
  const readMs: number[] = [];
  const decisions: number[] = [];
  const answered = new Set<string>();
  const control = { ...env, uow: await storage.unitOfWork("wave.approval") };
  const p95 = (values: number[]) => Math.round(values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? 0);
  const reader = await (storage.readOnlyUnit?.("wave.read") ?? storage.unitOfWork("wave.read"));
  const observer = { ...env, uow: reader };
  let tick = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    delays.push(Math.max(0, now - tick - 10));
    tick = now;
  }, 10);
  try {
    const sessionId = session.id;
    await generate(env, { caller: ann, sessionId, message: "start" });
    await uow.commit();
    const children = await uow.sessions.childrenOf(sessionId, { parentTurnId: null });
    await uow.commit();
    if (children.length !== count) throw Error("accepted " + children.length + " of " + count);
    for (;;) {
      if (approvals && answered.size < count) {
        const asks = await listPendingApprovals(observer, { caller: ann, sessionId });
        await reader.commit();
        for (const ask of asks) {
          if (ask.tool !== edit.name || answered.has(ask.raisedSessionId)) throw Error("unexpected approval");
          const at = performance.now();
          await answerApproval(control, {
            caller: ann, sessionId, askId: ask.askId, raisedSessionId: ask.raisedSessionId, approved: true,
          });
          await control.uow.commit();
          decisions.push(performance.now() - at);
          answered.add(ask.raisedSessionId);
        }
      }
      const before = performance.now();
      const jobs = await listJobs(observer, { caller: ann, sessionId, limit: count + 1 });
      await reader.commit();
      readMs.push(performance.now() - before);
      const failed = jobs.find(j => j.state !== AiJobState.Running && j.state !== AiJobState.Succeeded);
      if (failed || errors.length) throw Error(JSON.stringify({ failed, errors: errors.slice(0, 2) }));
      if (jobs.length === count && jobs.every(j => j.state === AiJobState.Succeeded && j.delivery !== null)) break;
      if (elapsed() > 270000) throw Error("STALE: jobs");
      if (readyMs && done < count) {
        const requested = performance.now();
        await runGitAsync(["status", "--porcelain"], repo, { priority: GitPriority.Interactive, queueTimeoutMs: 5000 });
        statusMs.push(performance.now() - requested);
      }
      await Bun.sleep(500);
    }
    if (approvals && answered.size !== count) throw Error("missing approvals " + answered.size);
    if (done !== count || child.calls !== count * 2 || await git("status", "--porcelain") || await git("ls-files")) throw Error("incomplete wave " + JSON.stringify({ done, calls: child.calls, errors }));
    const lagP95 = p95(delays);
    const readP95 = p95(readMs);
    const statusP95 = p95(statusMs);
    flushHostLog();
    const log = await readFile(join(root, "host.log"), "utf8").catch(() => "");
    const events = log.split("\n").filter(Boolean).map(line => JSON.parse(line));
    const waits = events.filter(e => e.kind === HostLogKind.LeaseWait);
    if (waits.some(e => e.outcome === "timeout")) throw Error("database lease timeout");
    const slowestLeaseWait = Math.max(0, ...waits.map(e => e.waitedMs));
    const slowestGitWait = Math.max(0, ...events.filter(e => e.kind === HostLogKind.GitQueue).map(e => e.waitMs));
    console.log(JSON.stringify({ count, decisions: decisions.length, decisionP95: p95(decisions), lagP95, readP95, statusP95, statusSamples: statusMs.length, slowestLeaseWait, slowestGitWait, readyMs, done, elapsedMs: elapsed(), rssMiB: Math.round(process.memoryUsage.rss()/1048576) }));
  } finally { clearInterval(beat); clearInterval(timer); await storage.close(); }
}

const ceiling = Number(process.argv[2] ?? 128);
if (!Number.isSafeInteger(ceiling) || ceiling < 1 || !Number.isInteger(Math.log2(ceiling))) throw Error("expected power of two");
if (process.argv[3] === "--worker") {
  const root = process.argv[4]!;
  if (process.env.STORAGE_URL !== "libsql:" + root.replaceAll("\\", "/")) throw Error("unexpected storage");
  await wave(root, ceiling);
} else {
  const first = Number(process.argv[3] ?? 1);
  if (!Number.isInteger(Math.log2(first)) || first < 1 || first > ceiling) throw Error("invalid starting wave");
  for (let count = first; count <= ceiling; count *= 2) {
    const root = mkdtempSync(join(tmpdir(), "agent-repo-wave-"));
    console.log("START", count);
    try {
      const env = { ...process.env, STORAGE_URL: "libsql:" + root.replaceAll("\\", "/") };
      for (const key of Object.keys(env)) if (key.startsWith("GIT_")) Reflect.deleteProperty(env, key);
      Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "empty-config") });
      const child = Bun.spawn([process.execPath, import.meta.path, String(count), "--worker", root], {
        env, stdout: "inherit", stderr: "inherit", windowsHide: true,
      });
      const timeout = setTimeout(() => { console.error("STALE: repository wave"); child.kill(); }, 300000);
      try { if (await child.exited !== 0) throw Error("failed at " + count); } finally { clearTimeout(timeout); }
      const db = new Database(join(root, "wave.db"), { readonly: true });
      try {
        if (db.query("PRAGMA integrity_check").values()[0]?.[0] !== "ok" || db.query("PRAGMA foreign_key_check").get()) throw Error("database verification failed");
        const [total, children, delivered] = db.query(
          "SELECT COUNT(*), COUNT(DISTINCT child_session_id), COUNT(delivery) FROM session_jobs WHERE state = ?"
        ).values(AiJobState.Succeeded)[0]!;
        if (total !== count || children !== count || delivered !== count) throw Error("persisted jobs mismatch");
        console.log("verified", count);
      } finally { db.close(); }
    } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  }
}
