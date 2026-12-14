import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createClient } from "@agent-harness/client-sdk";
import { newSessionProject, SessionTurnState } from "@agent-harness/sessions";
import { trustedWorktreeGit } from "@agent-harness/plugin-projects";
import { runSelfEditOwnedProcess, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { publishSwapFile } from "../../scripts/selfedit/SwapFiles";
import { canonicalSelfEditPath } from "../../scripts/selfedit/Lock";
import { ANN, cleanup, startServer } from "../api/Support";
import { quietChat } from "../host/QuietChat";

afterEach(cleanup);
test.each([["source promotion", false], ["failed gate", true]] as const)("actual SDK/source ownership: %s", async (_name, failGate) => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "source-vertical-")), base = join(root, "repo"), nativeBinary = join(root, "lease.exe"); mkdirSync(base);
  const git = trustedWorktreeGit();
  git(["init", "-qb", "main"], base); git(["config", "user.name", "fixture"], base); git(["config", "user.email", "fixture@example.test"], base);
  writeFileSync(join(base, ".gitignore"), ".env\nartifact.js\nwork/\n"); writeFileSync(join(base, "base.txt"), "base\n");
  git(["add", "."], base); git(["commit", "-qm", "base"], base);
  writeFileSync(join(base, ".env"), "BUILD_CREDENTIAL=synthetic_source_canary_6159\n");
  const gate = join(root, "gate.js"); writeFileSync(gate, failGate ? 'console.error("synthetic gate refusal");process.exit(7);' : 'import{writeFileSync}from"node:fs";if(process.env.AGENT_HARNESS_PROVIDER!=="fake")throw Error("provider");writeFileSync("artifact.js","export const fixture=true;\\n");console.log("gate passed");');
  const compiled = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", nativeBinary], { timeout: 20000, windowsHide: true });
  if (compiled.exitCode !== 0) throw new Error(compiled.stderr.toString());
  const running = await startServer({ projects: join(root, "projects"), secrets: { providers: ["env"], env: {} } });
  const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  try {
    await quietChat(running.host);
    const { session } = await running.host.createSession({ caller: ANN });
    const { project } = await running.host.createProject({ caller: ANN, name: "Source fixture", repos: [base] });
    await running.host.withEnv(env => env.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id })));
    const { issue } = await running.host.createIssue({ caller: ANN, sessionId: session.id, title: "Synthetic source change", body: "Write feature.txt and commit the isolated candidate." });
    const before = git(["rev-parse", "HEAD"], base), common = canonicalSelfEditPath(git(["rev-parse", "--path-format=absolute", "--git-common-dir"], base));
    const made = await client.selfEdit.create({ requestId: randomUUID(), sessionId: session.id, issueId: issue.id,
      target: { repoIdentity: common, baseCheckout: base, baseRef: "refs/heads/main", capturedBaseSha: before, deploymentId: "fixture", deployedBuildId: "old" },
      authorization: { executionMode: "trusted_same_user", worktree: true, envCopy: true, localMerge: true, restart: true, commands: [
        { purpose: "candidate", argv: ["git", "add", "feature.txt"], timeoutMs: 10000 }, { purpose: "candidate", argv: ["git", "commit", "-qm", "candidate"], timeoutMs: 10000 },
        { purpose: "gate", argv: [process.execPath, "--no-env-file", gate], timeoutMs: 10000 },
      ] }, deadline: new Date(Date.now() + 180000).toISOString() });
    expect(made.phase).toBe("requested");
    const result = join(root, "result.json"), config = join(root, "controller.json"), operationId = randomUUID(), owner = selfEditProcessIdentity();
    writeFileSync(config, JSON.stringify({ database: `libsql:${join(running.dir, "api.db").replaceAll("\\", "/")}`, root, base, nativeBinary, jobId: made.jobId, projectId: project.id, projectRoot: project.rootPath, sessionId: session.id, result, gate, failGate }));
    publishSwapFile(join(root, `${operationId}.intent.json`), JSON.stringify({ operationId, jobName: `Local\\selfedit-${operationId}`, jobId: made.jobId, attempt: 1, sessionId: session.id, owner }));
    const environment: Record<string, string> = {};
    for (const name of ["PATH", "SystemRoot", "TEMP", "TMP"]) if (process.env[name] !== undefined) environment[name] = process.env[name]!;
    const receipt = await runSelfEditOwnedProcess({ owner, jobId: made.jobId, attempt: 1, sessionId: session.id, operationId, executable: process.execPath,
      arguments: ["--no-env-file", resolve("tests/scripts/fixtures/SourceController.ts"), config], cwd: root, environment, timeoutMs: 160000, receiptPath: join(root, `${operationId}.json`), signal: AbortSignal.timeout(170000), receive: (chunk, stream) => { if (stream === "stdout") process.stdout.write(chunk); } });
    const observed = JSON.parse(readFileSync(result, "utf8"));
    expect(receipt).toMatchObject({ exitCode: 0, activeProcesses: 0, timedOut: false });
    expect(observed).toMatchObject({ phase: failGate ? "blocked" : "handoff", callerKind: ANN.kind, asks: 0, parentState: failGate ? SessionTurnState.Failed : SessionTurnState.FinalAnswer, sourceResourcesClosed: true });
    expect(observed.children).toHaveLength(failGate ? 1 : 3);
    expect(observed).toMatchObject({ configurationDigest: "c".repeat(64), configurationCollisionRefused: true });
    expect(await client.selfEdit.status({ jobId: made.jobId })).toMatchObject({ phase: failGate ? "blocked" : "handoff", sourceMerged: !failGate });
    if (failGate) expect(git(["rev-parse", "HEAD"], base)).toBe(before);
    else expect(git(["rev-parse", "HEAD^{tree}"], base)).not.toBe(git(["rev-parse", `${before}^{tree}`], base));
    expect(git(["status", "--porcelain"], base)).toBe("");
    if (!failGate) expect(readFileSync(join(base, "feature.txt"), "utf8")).toBe("synthetic source change\n");
    expect(JSON.stringify(observed)).not.toContain("synthetic_source_canary_6159");
  } finally { await client.close(); await cleanup(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}, 210000);
