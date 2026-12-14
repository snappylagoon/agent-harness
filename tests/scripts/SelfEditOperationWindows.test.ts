import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { newId } from "@agent-harness/core";
import { observeSelfEditOperation, runSelfEditOwnedProcess } from "../../packages/sessions/src/selfedit/NativeProcess";
import { currentSelfEditTestProcess } from "../support/SelfEditProcessSupport";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
test.each(["root_exit", "cancel", "timeout"])("Windows owned operation confirms descendant exit on %s", async cause => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "selfedit-owned-process-")); roots.push(root);
  const script = join(root, "fixture.ts"), childPid = join(root, "child.pid");
  writeFileSync(script, `import{spawn}from"node:child_process";import{writeFileSync}from"node:fs";const c=spawn(process.execPath,["--no-env-file","-e","setInterval(()=>{},1000)"],{stdio:"ignore",detached:true});writeFileSync("child.pid",String(c.pid));c.unref();${cause === "root_exit" ? '' : 'console.log("ready");setInterval(()=>{},1000);'}`);
  const env: Record<string, string> = {}; for (const key of ["PATH", "SystemRoot", "TEMP", "TMP"]) if (process.env[key]) env[key] = process.env[key]!;
  const controller = new AbortController();
  const receipt = await runSelfEditOwnedProcess({ owner: currentSelfEditTestProcess(), jobId: "synthetic-job", attempt: 1, sessionId: "synthetic-child", operationId: newId(), executable: process.execPath, arguments: ["--no-env-file", script], cwd: root, environment: env, timeoutMs: cause === "timeout" ? 1000 : 10000, receiptPath: join(root, "receipt.json"), signal: controller.signal, receive: chunk => { if (cause === "cancel" && chunk.toString().includes("ready")) controller.abort(); } });
  expect(receipt.activeProcesses).toBe(0); expect(receipt.creationTime).toMatch(/^\d+$/); expect(receipt.timedOut).toBe(cause === "timeout");
  expect(existsSync(childPid)).toBe(true);
  const pid = Number(readFileSync(childPid, "utf8"));
  let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
  expect(alive).toBe(false);
}, 25000);

test("Windows refuses a reused owner PID with a different process birth before candidate effects", async () => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "selfedit-owned-birth-")); roots.push(root);
  const identity = currentSelfEditTestProcess();
  await expect(runSelfEditOwnedProcess({ owner: { ...identity, creationTime: String(BigInt(identity.creationTime) + 1n) }, jobId: "fixture", attempt: 1, sessionId: "fixture", operationId: newId(), executable: process.execPath, arguments: ["--no-env-file", "-e", 'require("node:fs").writeFileSync("unexpected","x")'], cwd: root, environment: { SystemRoot: process.env.SystemRoot! }, timeoutMs: 2000, receiptPath: join(root, "receipt.json"), signal: new AbortController().signal, receive: () => undefined })).rejects.toThrow("stop proof");
  expect(existsSync(join(root, "unexpected"))).toBe(false);
}, 15000);

test("Windows owner death stops descendants without inventing a missing completion receipt", async () => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "selfedit-owned-parent-"));
  const operationId = newId();
  const workerFile = join(root, "worker.ts"), commandFile = join(root, "command.ts"), receiptPath = join(root, "receipt.json");
  writeFileSync(commandFile, 'import{spawn}from"node:child_process";import{writeFileSync}from"node:fs";const c=spawn(process.execPath,["--no-env-file","-e","setInterval(()=>{},1000)"],{stdio:"ignore",detached:true});writeFileSync("child.pid",String(c.pid));c.unref();console.log("ready");setInterval(()=>{},1000);');
  writeFileSync(workerFile, `import{runSelfEditOwnedProcess}from ${JSON.stringify(resolve("packages/sessions/src/selfedit/NativeProcess.ts"))};import{currentSelfEditTestProcess}from ${JSON.stringify(resolve("tests/support/SelfEditProcessSupport.ts"))};import{writeFileSync}from"node:fs";const identity=currentSelfEditTestProcess();writeFileSync(${JSON.stringify(join(root, `${operationId}.intent.json`))},JSON.stringify({operationId:${JSON.stringify(operationId)},jobName:${JSON.stringify(`Local\\selfedit-${operationId}`)},jobId:"fixture",attempt:1,sessionId:"fixture",owner:identity}));const env={PATH:process.env.PATH!,SystemRoot:process.env.SystemRoot!,TEMP:process.env.TEMP!};await runSelfEditOwnedProcess({owner:identity,jobId:"fixture",attempt:1,sessionId:"fixture",operationId:${JSON.stringify(operationId)},executable:process.execPath,arguments:["--no-env-file",${JSON.stringify(commandFile)}],cwd:${JSON.stringify(root)},environment:env,timeoutMs:10000,receiptPath:${JSON.stringify(receiptPath)},signal:new AbortController().signal,receive:c=>process.stdout.write(c)});`);
  const worker = Bun.spawn([process.execPath, "--no-env-file", workerFile], { cwd: root, stdout: "pipe", stderr: "pipe", timeout: 20000 });
  const reader = worker.stdout.getReader(); let output = "";
  const deadline = setTimeout(() => worker.kill(), 15000);
  try {
    while (!output.includes("ready")) { const chunk = await reader.read(); if (chunk.done) throw new Error("Synthetic owner did not start"); output += new TextDecoder().decode(chunk.value); }
    worker.kill(); await worker.exited;
    const until = Date.now() + 10000;
    const pid = Number(readFileSync(join(root, "child.pid"), "utf8"));
    let alive = true;
    while (alive && Date.now() < until) { try { process.kill(pid, 0); } catch { alive = false; } if (alive) await Bun.sleep(20); }
    if (existsSync(receiptPath)) expect(JSON.parse(readFileSync(receiptPath, "utf8")).activeProcesses).toBe(0);
    const intent = JSON.parse(readFileSync(join(root, `${operationId}.intent.json`), "utf8"));
    expect(observeSelfEditOperation(intent, root)).toEqual({ state: "stopped", evidence: "exited_owner_empty_job" });
    expect(alive).toBe(false); roots.push(root);
  } finally { clearTimeout(deadline); if (worker.exitCode === null) { worker.kill(); await worker.exited; } reader.releaseLock(); }
}, 35000);

test("Windows recovery refuses absent completion while the exact engine owner is still live", () => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "selfedit-owned-observe-")); roots.push(root);
  const operationId = newId();
  const intent = { operationId, jobName: `Local\\selfedit-${operationId}`, jobId: "fixture", attempt: 1, sessionId: "fixture", owner: currentSelfEditTestProcess() };
  writeFileSync(join(root, `${operationId}.intent.json`), JSON.stringify(intent));
  expect(observeSelfEditOperation(intent, root)).toEqual({ state: "unconfirmed" });
  expect(observeSelfEditOperation({ ...intent, jobId: "foreign-job" }, root)).toEqual({ state: "unconfirmed" });
}, 25000);
