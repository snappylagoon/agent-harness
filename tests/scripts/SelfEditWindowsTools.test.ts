import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("SystemRoot-only trusted helpers preserve exact process env, secret permissions and stop evidence without literal cache paths", async () => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "selfedit-os-helpers-"));
  const source = join(root, "source.env"), destination = join(root, "private.env");
  writeFileSync(source, "synthetic_helper_opaque_bytes\n");
  const script = [
    'import{selfEditProcessIdentity}from ' + JSON.stringify(resolve("packages/sessions/src/selfedit/ProcessIdentity.ts")) + ';',
    'import{trustedSecretFiles}from ' + JSON.stringify(resolve("packages/sessions/src/selfedit/SecretFiles.ts")) + ';',
    'import{runSelfEditOwnedProcess,observeSelfEditOperation}from ' + JSON.stringify(resolve("packages/sessions/src/selfedit/NativeProcess.ts")) + ';',
    'import{writeFileSync,openSync,fsyncSync,closeSync,unlinkSync}from"node:fs";',
    'const root=' + JSON.stringify(root) + ',owner=selfEditProcessIdentity();',
    'await trustedSecretFiles.restrictDirectory(root);await trustedSecretFiles.copy(' + JSON.stringify(source) + ',' + JSON.stringify(destination) + ');await trustedSecretFiles.verify(' + JSON.stringify(source) + ',' + JSON.stringify(destination) + ');',
    'const operationId="system-root-only",intent={operationId,jobName:"Local\\\\selfedit-"+operationId,jobId:"synthetic",attempt:1,sessionId:"synthetic",owner};',
    'const fd=openSync(root+"/"+operationId+".intent.json","wx",0o600);try{writeFileSync(fd,JSON.stringify(intent));fsyncSync(fd)}finally{closeSync(fd)};',
    'let output="";const receipt=await runSelfEditOwnedProcess({owner,operationId,jobId:"synthetic",attempt:1,sessionId:"synthetic",executable:process.execPath,arguments:["--no-env-file","-e","console.log(JSON.stringify(Object.keys(process.env).sort()))"],cwd:root,environment:{SystemRoot:process.env.SystemRoot},timeoutMs:5000,receiptPath:root+"/"+operationId+".json",signal:new AbortController().signal,receive:(chunk,stream)=>{if(stream==="stdout")output+=chunk.toString()}});',
    'unlinkSync(' + JSON.stringify(destination) + ');console.log(JSON.stringify({exitCode:receipt.exitCode,activeProcesses:receipt.activeProcesses,names:JSON.parse(output.trim()),stopped:observeSelfEditOperation(intent,root).state}));',
  ].join("\n");
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", script], { cwd: root, env: { SystemRoot: process.env.SystemRoot! }, stdout: "pipe", stderr: "pipe", timeout: 25000 });
  try {
    const [exit, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    expect(exit).toBe(0);
    expect(JSON.parse(stdout.trim())).toEqual({ exitCode: 0, activeProcesses: 0, names: ["SystemRoot"], stopped: "stopped" });
    expect(readFileSync(source, "utf8")).toBe("synthetic_helper_opaque_bytes\n");
    expect(existsSync(destination)).toBe(false); expect(existsSync(destination + ".partial")).toBe(false);
    expect(existsSync(join(root, "%SystemDrive%"))).toBe(false);
  } finally { if (child.exitCode === null) { child.kill(); await child.exited; } rmSync(root, { recursive: true, force: true }); }
}, 30000);
