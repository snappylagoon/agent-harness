import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { ManagedSidecarManager, managedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import type { ManagedDesktopPort } from "@agent-harness/app/sidecar/Managed";
import { swapDigest } from "../../scripts/selfedit/SwapFiles";
import { runSwapProcess } from "../../scripts/SelfEditSwap";
import { withTimeout } from "@agent-harness/core/Async";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { selfEditDeploymentId } from "@agent-harness/core";
import { parseManagedDirectories } from "../../scripts/selfedit/ManagedOwner";

const hex = (text: string): string => Buffer.from(text).toString("hex");
const unhex = (text: string): string => Buffer.from(text, "hex").toString("utf8");
const key = (text: string): string => createHash("sha256").update(text).digest("hex");
test.skipIf(process.platform !== "win32").each(["baseline", "controller_custody", "damaged_companion", "generation_file_as_directory"] as const)("%s: actual bundled bootstrap controller requires native desktop SDK ACK before release and survives page close", async tier => {
  const root = mkdtempSync(join(tmpdir(), "desktop-controller-")), deployment = join(root, "deployment"), helper = join(root, "owner.exe"), nativeClient = join(root, "client.exe");
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined, manager: ManagedSidecarManager | undefined;
  let failed = false;
  try {
    for (const [source, out] of [["scripts/selfedit/PromotionLease.rs", helper], ["tests/scripts/fixtures/ManagedDesktopRelayProbe.rs", nativeClient], ["tests/scripts/fixtures/ManagedJobMembers.rs",join(root,"members.exe")]]) {
      const built = Bun.spawnSync(["rustc", "--edition", "2021", source!, "-o", out!], { timeout: 20000, windowsHide: true });
      if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    }
    for (const [source, name] of [[tier === "controller_custody" ? "tests/scripts/fixtures/ManagedControllerCustody.ts" : "scripts/selfedit/DesktopControllerEntry.ts", "driver"], [`apps/${HARNESS_NAME}-api/src/Sidecar.ts`, "engine"]]) {
      const built = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/BuildSidecar.ts", source!, join(root, `${name}.js`), "--script", "--minify"], { timeout: 30000, windowsHide: true });
      if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    }
    const load = (name: string) => {
      const path = join(root, `${name}.js`), manifest = JSON.parse(readFileSync(`${path}.manifest.json`, "utf8"));
      return { program: manifest.runtime.program as string, programDigest: manifest.runtime.digest as string, script: path, scriptDigest: manifest.entry.digest as string, assets: manifest.assets as { path: string; digest: string; bytes: number }[] };
    };
    const driver = load("driver"), engine = load("engine"), buildId = JSON.parse(readFileSync(`${engine.script}.manifest.json`, "utf8")).buildId as string;
    if (tier === "damaged_companion") {
      if (engine.assets.length === 0) throw new Error("actual_engine_companion_required");
      appendFileSync(join(root, engine.assets[0]!.path), "tampered");
    }
    child = Bun.spawn([nativeClient, helper, join(root, "source"), deployment], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader(); let pending = "";
    const line = () => withTimeout(20, async () => {
      while (!pending.includes("\n")) { const chunk = await reader.read(); if (chunk.done) throw new Error("desktop client ended"); pending += new TextDecoder().decode(chunk.value); if (pending.length > 65536) throw new Error("desktop client metadata bound"); }
      const at = pending.indexOf("\n"), result = pending.slice(0, at).trim(); pending = pending.slice(at + 1); return result;
    }, () => new Error("STALE: actual desktop controller metadata"));
    const send = async (frame: string) => { child!.stdin.write(`${frame}\n`); await child!.stdin.flush(); return line(); };
    const lease = (await line()).split(" "), sourceGeneration = Number(lease[3]), generation = Number(lease[4]), pipe = lease[5]!;
    expect(lease[0]).toBe("LEASE");
    const main = (fields: string[]) => send(`MAIN ${sourceGeneration} ${generation} ${hex(fields.join("\t"))}`);
    const roots = (await main(["ROOTS"])).split(" ");
    const directories = parseManagedDirectories(await main(["DIRECTORIES"]));
    const directoryFileId = tier === "generation_file_as_directory" ? roots[4]! : directories.deploymentDirectoryFileId;
    const resource = { pipeName: pipe, owner: { pid: Number(lease[1]), createdAt: lease[2]! }, sourceRoot: unhex(roots[1]!), deploymentRoot: unhex(roots[2]!), sourceFileId: roots[3], deploymentFileId: roots[4], sourceGeneration, generation,
      sourceDirectoryFileId: directories.sourceDirectoryFileId, deploymentDirectoryFileId: directoryFileId, deploymentId: selfEditDeploymentId(directoryFileId) };
    const common = { version: 1, tier: "trusted_bun_script", clientTier: "desktop", helper: { program: helper, digest: swapDigest(helper) }, driver, engine, resource };
    const controllerId = "actual-script-controller", controllerKey = key(controllerId);
    const args = ["--no-install", "--no-env-file", driver.script];
    const started = (await main(["CONTROLLER_START", controllerKey, hex(driver.program), hex(deployment), String(args.length), ...args.map(hex), hex(JSON.stringify({ ...common, stage: { kind: "prepared" } }))])).split(" ");
    expect(started[0]).toBe("CONTROLLER");
    const ready = await send(`WAIT ${controllerKey} READY`);
    if (tier === "damaged_companion" || tier === "generation_file_as_directory") {
      expect(ready).toBe("REFUSED");
      const failures = readdirSync(deployment).filter(name => name.endsWith(".refusal.json")).map(name => JSON.parse(readFileSync(join(deployment,name),"utf8")));
      expect(failures).toEqual([{ event: "desktop_controller_refused", code: tier === "damaged_companion" ? "desktop_artifact_digest_invalid" : "desktop_directory_identity_invalid" }]);
      const stopped = await withTimeout(3, async () => {
        for (;;) { const observation = await main(["CONTROLLER_OBSERVE", controllerKey]); if (!observation.startsWith("RUNNING ")) return observation; await Bun.sleep(10); }
      }, () => new Error("STALE: refused controller stop"));
      expect(stopped).toStartWith("STOPPED ");
      expect(await main(["OBSERVE", key("actual-script-engine")])).toBe("REFUSED");
      expect(readdirSync(deployment).some(name => name.startsWith("engine-"))).toBe(false);
      reader.releaseLock(); return;
    }
    if (!ready.startsWith("CONTROLLER ")) throw new Error(readdirSync(deployment).filter(name => name.endsWith(".refusal.json")).map(name => readFileSync(join(deployment,name),"utf8")).join(";") || "controller_ready_refused_without_diagnostic");
    const launchId = "actual-script-engine", connectionRef = "native:actual-script", engineArgs = ["--no-install", "--no-env-file", engine.script, "--data", join(deployment, "data")];
    const birth = (await main(["LAUNCH_BOOTSTRAP", key(launchId), hex(engine.program), hex(deployment), hex(connectionRef), hex("agha_launch_synthetic_controller_6159"), "", String(engineArgs.length), ...engineArgs.map(hex)])).split(" ");
    expect(birth[0]).toBe("STARTED");
    const engineProcess = { pid: Number(birth[2]), createdAt: birth[3]! }, endpointGeneration = Number(birth[1]);
    const stage = { kind: "bootstrapped", previous: { launchId, connectionRef, process: engineProcess, generation: endpointGeneration, credentialRef: "private:bootstrap", artifactDigest: engine.scriptDigest, buildId },
      controller: { launchId: controllerId, process: { pid: Number(started[2]), createdAt: started[3] }, generation: Number(started[1]) } };
    if (tier === "controller_custody") writeFileSync(join(deployment, "controller-custody.json"), JSON.stringify({ binary: helper, pipeName: pipe, lease: { owner: resource.owner, sourceGeneration, generation }, controllerId, controllerGeneration:Number(started[1]), accountingProbe:join(root,"members.exe"), launchId, birth: { generation: endpointGeneration, process: engineProcess } }));
    expect(await main(["CONTROLLER_BOOTSTRAP", controllerKey, hex(JSON.stringify({ ...common, stage }))])).toStartWith("CONTROLLER ");
    expect(await send(`WAIT ${controllerKey} BOOTSTRAPPED`)).toStartWith("CONTROLLER ");
    expect(await main(["OFFER", key(launchId), "bootstrap", engine.scriptDigest, hex(buildId), "", "", "", "", "", ""])).toBe("OFFERED");
    const offer = managedDesktopOffer(JSON.parse(unhex((await main(["CLIENT_OFFER"])).slice(6))));
    const desktopFields = [hex(connectionRef), String(endpointGeneration), String(engineProcess.pid), engineProcess.createdAt];
    expect(await main(["CLIENT_ACK_QUERY", ...desktopFields])).toBe("REFUSED");
    const native: ManagedDesktopPort = {
      bootstrap: async () => offer,
      resolve: async () => { const response = (await main(["CLIENT_CONNECTION", ...desktopFields])).split(" "); if (response[0] !== "CONNECTION") throw new Error("native endpoint refused"); const metadata = JSON.parse(unhex(response[1]!)); return { baseUrl: `http://127.0.0.1:${metadata.port}`, token: unhex(response[2]!) }; },
      observe: async () => { const response = (await main(["CLIENT_OBSERVE", ...desktopFields])).split(" "); const state = JSON.parse(unhex(response[2]!)); return { phase: state.data.phase, acceptedUserWrites: state.data.accepted_user_writes, releaseConfirmed: response[1] === "1" }; },
      acknowledge: async () => { const response = await main(["CLIENT_ACK", ...desktopFields]); if (!response.startsWith("ACK ")) throw new Error("native ACK refused"); return { connectionRef, generation: endpointGeneration, process: engineProcess, context: offer.context }; },
      shutdown: async () => { throw new Error("fixture uses explicit native owner shutdown"); },
    };
    manager = new ManagedSidecarManager(native);
    await manager.start();
    const event = await runSwapProcess({ program: helper, args: ["--owner-request", `${pipe}-desktop`, String(resource.owner.pid), resource.owner.createdAt, "10000"], workingDirectory: deployment, env: {}, input: "WAIT 1", signal: AbortSignal.timeout(12000), timeoutMs: 11000 });
    expect(event.stdout.trim()).toStartWith("EVENT ");
    expect(JSON.parse(unhex(event.stdout.trim().slice(6))).kind).toBe("released");
    await manager.acceptReleased(offer); expect(manager.phase).toBe("ready");
    if (tier === "controller_custody") {
      await withTimeout(10, async () => { while (!existsSync(join(deployment, "controller-custody-proof.json"))) await Bun.sleep(20); }, () => new Error("STALE: controller custody proof"));
      const proof = JSON.parse(readFileSync(join(deployment, "controller-custody-proof.json"), "utf8"));
      expect(proof).toMatchObject({ synchronousFence: true, activeProcesses:2, queryMembers: 1, dataFenceClear:true, staleRefused: true, health: true });
      expect(proof.dataFenceClear).toBe(proof.activeProcesses === 1 + proof.queryMembers);
      console.log("CONTROLLER_NATIVE_MEMBERS",proof.members);
      expect(proof.controller).toEqual(stage.controller.process);
      expect(await main(["DRIVER_ENDPOINT", key(launchId), ...desktopFields.slice(1)])).toBe("REFUSED");
    }
    const session = await manager.client.sessions.create({}); expect(session.session.id).toBeTruthy();
    await manager.close(); manager = undefined;
    expect(await main(["CONTROLLER_OBSERVE", controllerKey])).toStartWith("RUNNING ");
    expect(await main(["OBSERVE", key(launchId)])).toStartWith("RUNNING ");
    reader.releaseLock();
  } catch (error) { failed = true; throw error; } finally {
    await manager?.close();
    if (child && child.exitCode === null) { child.stdin.write("QUIT\n"); child.stdin.end(); await withTimeout(12, () => child!.exited, () => new Error("STALE: native desktop shutdown")); }
    if (child && !failed) expect(child.exitCode).toBe(0);
    if (child?.exitCode === 0 && !failed) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}, 90000);
