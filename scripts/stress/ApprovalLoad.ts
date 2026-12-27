import { join } from "node:path";
import { readFileSync } from "node:fs";
import { checkpointRef, encodeRefPart } from "@agent-harness/plugin-projects";
import { buildOrchLead } from "@agent-harness/plugin-providers/StressScript";
import { WireTurnState } from "@agent-harness/client-sdk";
import { ORCH_AGENT_FILES, ORCH_LEAD_AGENT } from "./Agents";
import { controlMessage, createDriver } from "./Driver";
import { acquireStressLock, startStressHost } from "./Spawn";
import { appUrlOf, browserAvailable, startViteServer } from "./Ui";
import { makeRepoFixture } from "./Fixtures";

function seed(path: string, session: string) {
  const commands = [];
  for (let i = 0; i < 120; i++) {
    const turn = "fixture-" + Math.floor(i / 2) + (i % 2 === 0 ? ".base" : "");
    const message = "agha checkpoint " + encodeRefPart(session) + " " + encodeRefPart(turn);
    commands.push(
      "commit " + checkpointRef(session, i + 1),
      "committer stress <test@localhost> 1700000000 +0000",
      "data " + message.length,
      message,
      "M 100644 inline sample.txt",
      "data " + String(i).length,
      String(i),
      "",
    );
  }
  const result = Bun.spawnSync(["git", "fast-import", "--quiet"], {
    cwd: path,
    stdin: Buffer.from(commands.join("\n") + "\n"),
    timeout: 10000,
  });
  if (!result.success) throw new Error(result.stderr.toString() || "STALE: git fast-import");
}

const start = Date.now();
const log = (line: string) => console.log(((Date.now() - start) / 1000).toFixed(2), line);
const available = await browserAvailable();
if (available.skipped) throw new Error(available.reason);
const lock = await acquireStressLock({ timeoutMs: 10000, log });
const cleanup: Array<() => Promise<unknown>> = [];
try {
  const server = await startViteServer(log);
  cleanup.push(() => server.stop());
  process.env["AGENT_HARNESS_CORS_ORIGINS"] = server.url;
  const host = await startStressHost({ id: "approval" + process.pid, profile: "stress-mock", priority: 0, agentFiles: ORCH_AGENT_FILES });
  cleanup.push(() => host.stop());
  log(host.hostLogPath);
  const driver = createDriver({ url: host.url, token: host.token, log });
  cleanup.push(() => driver.close());
  await driver.waitHealthy();
  const browser = await available.playwright.chromium.launch({ executablePath: available.edge, channel: "msedge", timeout: 30000 });
  cleanup.push(() => browser.close());
  const page = await browser.newPage();
  cleanup.push(() => page.close());
  page.setDefaultTimeout(30000);
  page.on("requestfailed", (r) => log(new URL(r.url()).pathname + " " + r.failure()?.errorText));
  page.on("pageerror", (e) => log(e.message.slice(0, 200)));
  page.on("response", (r) => {
    if (r.status() >= 400) log(new URL(r.url()).pathname + " " + r.status());
  });
  const ready = page.waitForResponse((r) => new URL(r.url()).pathname.includes("/approvals/inbox") && r.ok(), { timeout: 45000 });
  await page.goto(appUrlOf(server.url, host.url, host.token), { waitUntil: "commit" });
  const paths: string[] = [];
  for (let i = 0; i < 3; i++) {
    const repo = await makeRepoFixture({ files: 10, log });
    cleanup.unshift(() => repo.dispose());
    paths.push(repo.path);
  }
  const project = await driver.createProject("approval-load", paths);
  const parents = await Promise.all([1, 2].map((i) => driver.createSession({ title: "lead " + i, project: project.id, agent: ORCH_LEAD_AGENT })));
  await ready;
  for (const path of paths.slice(0, 2)) for (const parent of parents) seed(path, parent.id);
  const history = async () => {
    const now = Date.now();
    const results = await Promise.all(
      parents.flatMap(({ id }) =>
        Array.from({ length: 6 }, () => driver.client.sessions.turnChanges.list({ sessionId: id }, { signal: AbortSignal.timeout(150000) })),
      ),
    );
    log("12 history reads in " + (Date.now() - now) + "ms");
    return results.every(
      (r) =>
        "turns" in r &&
        r.turns.filter((t) => t.turnId.startsWith("fixture-") && t.files.length === 2 && t.added === 2 && t.removed === 2).length === 60,
    );
  };
  await page.evaluate(() => document.addEventListener("click", () => performance.mark("last-click"), true));
  let cold: Promise<boolean> | undefined;
  await Promise.all(
    parents.map(({ id }, index) => {
      const script = buildOrchLead(9, 0);
      const agents = script.steps[0]?.tools?.[0]?.input["agents"];
      if (!Array.isArray(agents) || !agents[0]) throw new Error("Missing child assignment");
      agents[0].task = controlMessage(
        { steps: [{ tools: [{ name: "bash", input: { command: "echo stress >> proof" + index + ".txt" } }] }, { text: "done" }], then: "stop" },
        "reply briefly",
      );
      return driver.startScript(id, script);
    }),
  );
  const deadline = Date.now() + 180000;
  let clicks = 0;
  while (true) {
    const groups = await Promise.all(parents.map((p) => driver.childSessions(p.id)));
    const inbox = (await driver.client.approvals.inbox({})).items;
    if (inbox.length > 0 || clicks > 0)
      cold ??= history().catch((error) => {
        log(String(error));
        return false;
      });
    const done = groups.map((g) => g.filter((c) => c.turnState === WireTurnState.FinalAnswer).length);
    log(JSON.stringify({ done, seen: groups.map((g) => g.length), asks: inbox.map((a) => a.tool), clicks }));
    const review = page.getByRole("button", { name: /Review approvals/ });
    const approve = page.getByRole("button", { name: "Approve", exact: true }).first();
    if ((await review.isVisible()) && !(await approve.isVisible())) await review.click();
    if ((await approve.isVisible()) && clicks < 2) {
      const before = Date.now();
      const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("answer"), { timeout: 20000 });
      await approve.click();
      const ack = await response;
      const timing = ack.request().timing();
      const click = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByName("last-click").at(-1)!.startTime);
      log(
        JSON.stringify({
          status: ack.status(),
          automationMs: Date.now() - before,
          clickMs: Math.round(timing.startTime + timing.responseStart - click),
          requestMs: Math.round(timing.responseStart - timing.requestStart),
        }),
      );
      if (!ack.ok()) throw new Error("approval refused");
      clicks++;
    }
    if (done.every((n) => n === 9)) {
      if (clicks !== 2) throw new Error("Missing browser approvals");
      for (const i of [0, 1]) {
        const proof = readFileSync(join(host.dataDir, "proof" + i + ".txt"), "utf8");
        if (proof.trim() !== "stress") throw new Error("Expected one execution per child");
      }
      log("Both commands executed exactly once");
      if (!(await cold) || !(await history())) throw new Error("Missing history");
      break;
    }
    if (Date.now() > deadline) throw new Error("STALE: approval load");
    await page.waitForTimeout(750);
  }
} finally {
  for (const stop of cleanup.reverse()) {
    log("cleanup");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([stop(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("STALE: approval load cleanup")), 30000);
      })]);
    } catch (error) {
      log(String(error));
      process.exitCode = 1;
    } finally {
      clearTimeout(timer);
    }
  }
  lock.release();
}
