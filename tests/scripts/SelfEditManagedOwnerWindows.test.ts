import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, renameSync, unlinkSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NativeManagedOwner } from "../../scripts/selfedit/ManagedOwner";
import { AiCallerSchema } from "@agent-harness/core";
import { createHash } from "node:crypto";
import { ManagedSidecarManager } from "@agent-harness/app/sidecar/Managed";
import type { ManagedDesktopOffer, ManagedDesktopPort } from "@agent-harness/app/sidecar/Managed";

describe.skipIf(process.platform !== "win32")("retained Windows promotion owner private pipe", () => {
  let build: string; let binary: string; let controllerProgram: string;let pinProbe:string;
  beforeAll(() => {
    build = mkdtempSync(join(tmpdir(), "managed-owner-build-")); binary = join(build, "owner.exe");
    const result = spawnSync("rustc", ["--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { timeout: 15000, windowsHide: true, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
    controllerProgram = join(build, "controller.exe");
    const controller = spawnSync("rustc", ["--edition", "2021", "tests/scripts/fixtures/ManagedController.rs", "-o", controllerProgram], { timeout: 15000, windowsHide: true, encoding: "utf8" });
    if (controller.status !== 0) throw new Error(controller.stderr);
    pinProbe=join(build,"pin-probe.exe");const probe=spawnSync("rustc",["--edition","2021","tests/scripts/fixtures/ManagedEngineProbe.rs","-o",pinProbe],{timeout:15000,windowsHide:true,encoding:"utf8"});if(probe.status!==0)throw new Error(probe.stderr);
  });
  afterAll(() => { if (build) rmSync(build, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  async function fixture(run: (f: { owner: NativeManagedOwner; root: string; child: Bun.Subprocess<"pipe", "pipe", "pipe">; stale: NativeManagedOwner }) => Promise<void>) {
    const container = mkdtempSync(join(tmpdir(), "managed-owner-")); const root = join(container, "deployment");
    const child = Bun.spawn([binary, join(container, "source"), root], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader(); let pending = "";
    const line = async () => {
      const end = Date.now() + 5000;
      while (!pending.includes("\n")) {
        const chunk = await Promise.race([reader.read(), Bun.sleep(Math.max(1, end - Date.now())).then(() => { throw new Error("STALE: managed owner receipt"); })]);
        if (chunk.done) throw new Error("managed_owner_fixture_exited"); pending += new TextDecoder().decode(chunk.value);
      }
      const at = pending.indexOf("\n"); const text = pending.slice(0, at).trim(); pending = pending.slice(at + 1); return text;
    };
    let owner: NativeManagedOwner | undefined;
    try {
      const receipt = (await line()).split(" "); expect(receipt[0]).toBe("LEASE");
      const lease = { owner: { pid: Number(receipt[1]), createdAt: receipt[2]! }, sourceGeneration: Number(receipt[3]), generation: Number(receipt[4]) };
      const pipeName = `managed-owner-${lease.owner.pid}-${lease.owner.createdAt}`;
      child.stdin.write(`MANAGED ${pipeName}\n`); await child.stdin.flush(); expect(await line()).toBe("MANAGED");
      child.stdin.end(); // External engine/session stdio disappearance must leave native custody intact.
      const options = { binary, pipeName, privateWorkingDirectory: root, lease, credential: async () => "synthetic-owner-secret" };
      owner = new NativeManagedOwner(options);
      await run({ owner, root, child, stale: new NativeManagedOwner(options) });
    } finally {
      if (owner && child.exitCode === null) await owner.shutdown(AbortSignal.timeout(5000)).catch(() => undefined);
      if (child.exitCode === null) await Promise.race([child.exited, Bun.sleep(2000).then(() => child.kill())]);
      await child.exited; reader.releaseLock();
      rmSync(container, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  test("managed file pins permit sibling atomic publish while refusing leaf mutation and ancestor rebinding",()=>fixture(async({owner,root})=>{
    const ancestor=join(root,"immutable"),leaf=join(ancestor,"config.json");mkdirSync(ancestor);writeFileSync(leaf,'{"fixed":1}');
    const probe=(operation:string,path:string,extra?:string)=>{const result=spawnSync(pinProbe,[operation,path,...(extra?[extra]:[])],{env:{},timeout:3000,windowsHide:true,encoding:"utf8"});if(result.status!==0)throw new Error("pin_probe_unavailable");return result.stdout.trim();};
    const identity=probe("--file-identity",leaf),ancestorIdentity=probe("--file-identity",ancestor);await owner.pin(leaf,AbortSignal.timeout(5000));
    for(const parent of[root,ancestor]){const partial=join(parent,"result.partial"),published=join(parent,"result.json");writeFileSync(partial,"result");renameSync(partial,published);expect(readFileSync(published,"utf8")).toBe("result");}
    expect(()=>writeFileSync(leaf,"changed")).toThrow();expect(()=>unlinkSync(leaf)).toThrow();expect(()=>renameSync(leaf,join(ancestor,"changed.json"))).toThrow();expect(()=>renameSync(ancestor,join(root,"moved"))).toThrow();
    expect(probe("--delete-access",ancestor)).toBe("REFUSED");
    const target=join(root,"outside"),empty=join(root,"empty");mkdirSync(target);mkdirSync(empty);expect(probe("--attempt-reparse",empty,target)).toBe("CHANGED");expect(probe("--directory-write-access",ancestor)).toBe("OPENED");expect(probe("--attempt-reparse",ancestor,target)).toBe("REFUSED");
    expect(probe("--file-identity",ancestor)).toBe(ancestorIdentity);expect(probe("--file-identity",leaf)).toBe(identity);expect(readFileSync(leaf,"utf8")).toBe('{"fixed":1}');
    const junction=join(root,"reparse");symlinkSync(ancestor,junction,"junction");try{await expect(owner.pin(join(junction,"config.json"),AbortSignal.timeout(5000))).rejects.toThrow();}finally{unlinkSync(junction);}
  }),15000);
  test("registered directory identities are held separately from generation files and permit sibling publication",()=>fixture(async({owner,root})=>{
    const signal=AbortSignal.timeout(15000),before=owner.receipt,files=await owner.roots(signal),directories=await owner.registeredDirectories(signal);
    const identity=(path:string)=>{const probe=spawnSync(pinProbe,["--file-identity",path],{env:{},timeout:3000,windowsHide:true,encoding:"utf8"});if(probe.status!==0)throw new Error("directory_identity_unconfirmed");return probe.stdout.trim();};
    expect(directories.sourceRoot.toLowerCase()).toBe(files.sourceRoot.toLowerCase());expect(directories.deploymentRoot.toLowerCase()).toBe(files.deploymentRoot.toLowerCase());
    expect(directories.sourceDirectoryFileId).toBe(identity(directories.sourceRoot));expect(directories.deploymentDirectoryFileId).toBe(identity(root));
    expect(directories.sourceDirectoryFileId).not.toBe(files.sourceFileId);expect(directories.deploymentDirectoryFileId).not.toBe(files.deploymentFileId);expect(directories.deploymentId).toBe(`deployment:${directories.deploymentDirectoryFileId}`);
    expect(await owner.currentLease(signal)).toEqual(before);
    expect(await owner.registeredDirectories(signal)).toEqual(directories);expect(await owner.currentLease(signal)).toEqual(before);
    for(const parent of[root,directories.sourceRoot]){const partial=join(parent,"directory-proof.partial"),published=join(parent,"directory-proof.json");writeFileSync(partial,"owned");renameSync(partial,published);expect(readFileSync(published,"utf8")).toBe("owned");expect(()=>renameSync(parent,`${parent}-moved`)).toThrow();}
  }),20000);
  test("a replacement deployment directory at the same path cannot retain the old installed identity",()=>fixture(async({owner,root,child})=>{
    const directories=await owner.registeredDirectories(AbortSignal.timeout(3000));
    await owner.shutdown(AbortSignal.timeout(5000));await child.exited;
    const moved=`${root}-retired`;renameSync(root,moved);mkdirSync(root);
    const identity=(path:string)=>{const probe=spawnSync(pinProbe,["--file-identity",path],{env:{},timeout:3000,windowsHide:true,encoding:"utf8"});if(probe.status!==0)throw new Error("directory_identity_unconfirmed");return probe.stdout.trim();};
    expect(identity(moved)).toBe(directories.deploymentDirectoryFileId);expect(identity(root)).not.toBe(directories.deploymentDirectoryFileId);
  }),15000);
  test("real API probe and ACK survive controller EOF while writes stay closed until explicit release", () => fixture(async ({ owner, root }) => {
    const signal = AbortSignal.timeout(20000);
    await owner.assert(signal);
    const roots = await owner.roots(signal);
    expect(roots.sourceRoot.toLowerCase()).toBe(resolve(root, "..", "source").toLowerCase());
    expect(roots.deploymentRoot.toLowerCase()).toBe(resolve(root).toLowerCase());
    expect(roots.sourceFileId).toMatch(/^[a-f0-9]{48}$/);
    expect(roots.deploymentFileId).not.toBe(roots.sourceFileId);
    const spec = { launchId: "candidate:fixture", program: process.execPath, args: [resolve("tests/scripts/fixtures/ManagedApiEngine.ts"), root], workingDirectory: root, connectionRef: "connection:fixture", credentialRef: "fixture-secret-ref" };
    const birth = await owner.launch(spec, signal);
    expect(await owner.launch(spec, signal)).toEqual(birth);
    expect(await owner.queryLaunch(spec.launchId, signal)).toEqual(birth);
    await expect(owner.launch({ ...spec, args: [...spec.args, "--different-spec"] }, signal)).rejects.toThrow("managed_owner_request_refused");
    const { sessionId } = JSON.parse(readFileSync(join(root, "session.json"), "utf8")) as { sessionId: string };
    const base = { receipt_id: spec.connectionRef, generation: birth.generation, deadline: Date.now() + 5000 };
    const probe = await owner.control(spec.launchId, { ...base, request_id: "probe", kind: "probe", caller: AiCallerSchema.parse({ id: "fixture" }), session_id: sessionId, cursor: 0 }, signal);
    if (!probe.ok || probe.kind !== "probe") throw new Error("native_probe_failed");
    expect(await owner.control(spec.launchId, { ...base, request_id: "ack", kind: "ack", session_id: sessionId, cursor: probe.data.cursor }, signal)).toMatchObject({ ok: true });
    expect(await owner.control(spec.launchId, { ...base, request_id: "closed", kind: "observe" }, signal)).toMatchObject({ ok: true, data: { phase: "probation", accepted_user_writes: false, verification: "acknowledged" } });
    // The full driver must commit journal/canonical completion here before making this explicit call.
    expect(await owner.control(spec.launchId, { ...base, request_id: "release", kind: "release" }, signal)).toMatchObject({ ok: true, data: { phase: "open" } });
    await expect(owner.stop(spec.launchId, { ...birth.process, createdAt: "1" }, signal)).rejects.toThrow("managed_owner_request_refused");
    await owner.stop(spec.launchId, birth.process, signal);
    await expect(owner.launch(spec, signal)).rejects.toThrow("managed_owner_request_refused");
    expect(await owner.observe(spec.launchId, signal)).toMatchObject({ kind: "stopped", process: birth.process });
    const metadata = readdirSync(root).filter((file) => file.endsWith(".birth")).map((file) => readFileSync(join(root, file), "utf8")).join("");
    expect(metadata).not.toContain("synthetic-owner-secret");
    expect(metadata).not.toContain("127.0.0.1");
  }), 30000);
  test("job rotation persists held generations and rejects stale scope and forged server birth", () => fixture(async ({ owner, stale, root, child }) => {
    const signal = AbortSignal.timeout(10000);
    const before = owner.receipt;
    const directories=await owner.registeredDirectories(signal);
    let provideDelayed!:(value:string)=>void;
    const delayed=new NativeManagedOwner({binary,pipeName:`managed-owner-${before.owner.pid}-${before.owner.createdAt}`,privateWorkingDirectory:root,lease:before,credential:()=>new Promise<string>((resolve)=>{provideDelayed=resolve;})});
    const lateLaunch=delayed.launch({launchId:"late-old-fence",program:process.execPath,args:[resolve("tests/scripts/fixtures/ManagedEngineChild.ts"),root],workingDirectory:root,connectionRef:"late-connection",credentialRef:"fixture-secret"},signal);
    await expect(owner.beginJob("next-job", 1, "deployment", signal)).rejects.toThrow("managed_owner_request_refused");
    const pipe = `managed-owner-${before.owner.pid}-${before.owner.createdAt}`;
    const digest = (id: string) => createHash("sha256").update(id).digest("hex");
    const controller = { launchId: "fixture-controller", program: controllerProgram, args: [pipe, String(before.owner.pid), before.owner.createdAt, String(before.sourceGeneration), String(before.generation), digest("next-job"), digest("deployment"), root], workingDirectory: root };
    const controllerBirth = await owner.startController(controller, "fixture-prepared", signal);
    expect(await owner.startController(controller, "fixture-prepared", signal)).toEqual(controllerBirth);
    await expect(owner.startController({ ...controller, launchId: "duplicate-controller" }, "fixture-prepared", signal)).rejects.toThrow();
    expect(await owner.bootstrapController(controller.launchId, "fixture-bootstrapped", signal)).toEqual(controllerBirth);
    const end = Date.now() + 3000; let receipt;
    while (!receipt && Date.now() < end) { try { receipt = await owner.queryJob("next-job", 1, "deployment", signal); } catch { await Bun.sleep(10); } }
    if (!receipt) throw new Error("STALE: actual controller BEGIN");
    expect(await owner.registeredDirectories(signal)).toEqual(directories);expect(await stale.registeredDirectories(signal)).toEqual(directories);
    await delayed.currentLease(signal);provideDelayed("synthetic-delayed-token");
    await expect(lateLaunch).rejects.toThrow("managed_owner_request_refused");expect(readdirSync(root).some((file)=>file.startsWith("engine-"))).toBe(false);
    console.info("managed rotation: persisted");
    expect(receipt).toMatchObject({ owner: before.owner, generation: before.generation + 1, sourceGeneration: before.sourceGeneration + 1 });
    await expect(stale.assert(signal)).rejects.toThrow("managed_owner_request_refused");
    expect(await stale.queryJob("next-job", 1, "deployment", signal)).toEqual(receipt);
    await expect(owner.beginJob("next-job", 1, "deployment", signal)).rejects.toThrow("managed_owner_request_refused");
    const exited = Date.now() + 3000;
    let observation = await owner.observeController(controller.launchId, signal);
    while (observation.kind !== "stopped" && Date.now() < exited) { await Bun.sleep(10); observation = await owner.observeController(controller.launchId, signal); }
    expect(observation).toMatchObject({ kind: "stopped", process: controllerBirth.process });
    expect(existsSync(join(root,"controller-descendant.ready"))).toBe(true);
    const replacement={...controller,launchId:"replacement-controller",args:[pipe,String(before.owner.pid),before.owner.createdAt,String(receipt.sourceGeneration),String(receipt.generation),digest("next-job"),digest("deployment"),root]};
    const replacementBirth=await owner.replaceController(replacement,"fixture-prepared",signal);
    expect(replacementBirth.process).not.toEqual(controllerBirth.process);
    await owner.bootstrapController(replacement.launchId,"fixture-bootstrapped",signal);
    const higher=Date.now()+3000;
    while(Date.now()<higher){const current=await owner.currentLease(signal);if(current.generation>receipt.generation)break;await Bun.sleep(10);}
    const replacementReceipt=await owner.queryJob("next-job",1,"deployment",signal);
    expect(await owner.registeredDirectories(signal)).toEqual(directories);
    expect(replacementReceipt.sourceGeneration).toBe(receipt.sourceGeneration+1);expect(replacementReceipt.generation).toBe(receipt.generation+1);
    receipt=replacementReceipt;
    console.info("managed rotation: replay and stale scope verified");
    const invalid = new NativeManagedOwner({ binary, pipeName: `managed-owner-${receipt.owner.pid}-${receipt.owner.createdAt}`, privateWorkingDirectory: root, lease: { ...receipt, owner: { ...receipt.owner, createdAt: "1" } }, credential: async () => "synthetic-unused-secret" });
    await expect(invalid.assert(signal)).rejects.toThrow("managed_owner_request_refused");
    console.info("managed rotation: forged server refused");
    // queryJob advanced this client's receipt only after observing the exact sealed job scope.
    await owner.assert(signal);
    console.info("managed rotation: pipe reused");
    const competing = spawnSync(binary, [join(root, "..", "source"), root], { timeout: 2000, windowsHide: true, encoding: "utf8" });
    expect(competing.status).not.toBe(0);
    expect(() => writeFileSync(join(root, "generation"), "1")).toThrow();
    await owner.shutdown(signal); await child.exited;
    console.info("managed rotation: owner closed");
    const reopened = spawnSync(binary, [join(root, "..", "source"), root], { input: "RELEASE\n", timeout: 2000, windowsHide: true, encoding: "utf8" });
    expect(reopened.status).toBe(0);
    expect(Number(reopened.stdout.trim().split(" ")[4])).toBe(receipt.generation + 1);
    expect(Number(reopened.stdout.trim().split(" ")[3])).toBe(receipt.sourceGeneration + 1);
  }), 15000);
  test("desktop SDK rebind reads retained session turn approval and cursor before a distinct native ACK, with page-close survival", () => fixture(async ({ owner, root }) => {
    const signal = AbortSignal.timeout(20000);
    const launchId = "desktop-fixture";
    const birth = await owner.launch({ launchId, program: process.execPath, args: [resolve("tests/scripts/fixtures/ManagedApiEngine.ts"), root], workingDirectory: root, connectionRef: "desktop-connection", credentialRef: "fixture-secret" }, signal);
    const retained = JSON.parse(readFileSync(join(root, "session.json"), "utf8")) as { sessionId: string; turnId: string; approvalId: string; cursor: number; buildId: string };
    const offer: ManagedDesktopOffer = { version: 1, clientTier:"api_fixture", connectionRef: "desktop-connection", generation: birth.generation, process: birth.process, owner: owner.receipt.owner, sourceGeneration: owner.receipt.sourceGeneration, leaseGeneration: owner.receipt.generation, artifactDigest: "a".repeat(64), buildId: retained.buildId, context: { kind: "job", jobId: "fixture-job", attempt: 1, supervisorReceiptId: "fixture-receipt", sessionId: retained.sessionId, cursor: retained.cursor, turnIds: [retained.turnId], approvalIds: [retained.approvalId] } };
    const base = { receipt_id: offer.connectionRef, generation: offer.generation, deadline: Date.now() + 10000 };
    const probe = await owner.control(launchId, { ...base, request_id: "desktop-probe", kind: "probe", caller: AiCallerSchema.parse({ id: "fixture" }), session_id: retained.sessionId, cursor: retained.cursor }, signal);
    if (!probe.ok || probe.kind !== "probe" || probe.data.cursor !== retained.cursor) throw new Error("desktop_engine_probe_failed");
    await owner.control(launchId, { ...base, request_id: "desktop-engine-ack", kind: "ack", session_id: retained.sessionId, cursor: retained.cursor }, signal);
    await owner.offerDesktop(launchId, offer, signal);
    await expect(owner.assertDesktopAck(offer, signal)).rejects.toThrow(); // Engine ACK alone is insufficient.
    const native: ManagedDesktopPort = {
      bootstrap: (signal) => owner.desktopOffer(signal), resolve: (offer, signal) => owner.resolveDesktop(offer, signal),
      observe:(offer,signal)=>owner.observeDesktop(offer,signal),
      acknowledge: async (offer, signal) => { const saved = await owner.acknowledgeDesktop(offer, signal); return { connectionRef: saved.connectionRef, generation: saved.generation, process: saved.process, context: saved.context }; },
      shutdown: (signal) => owner.shutdown(signal),
    };
    const observedFetch: typeof fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => { const response = await fetch(input, init); console.info(`desktop SDK read: ${new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname} status=${response.status}`); return response; }, { preconnect: fetch.preconnect });
    const rejectedTier=new ManagedSidecarManager(native);await expect(rejectedTier.start(signal)).rejects.toThrow("managed_desktop_client_tier_refused");await rejectedTier.close();
    const page = new ManagedSidecarManager(native, { fetch: observedFetch,clientTier:"api_fixture" });
    const first = await page.start(signal);
    expect(first.context).toEqual(offer.context); expect(page.phase).toBe("verified"); expect(page.swap.pending()).toBe(true);
    expect(await owner.assertDesktopAck(offer, signal)).toEqual(offer);
    await page.close();
    expect(await owner.observe(launchId, signal)).toMatchObject({ kind: "running", process: birth.process });
    const reopened = new ManagedSidecarManager(native,{clientTier:"api_fixture"});
    try { expect(await reopened.start(signal)).toEqual(first); await expect(reopened.acceptReleased(offer, signal)).rejects.toThrow("managed_desktop_release_unconfirmed"); }
    finally { await reopened.close(); }
    expect(await native.observe(offer, signal)).toEqual({ phase: "probation", acceptedUserWrites: false,releaseConfirmed:false });
  }), 30000);
  test("torn native birth record refuses another launch and retains the deployment fence", () => fixture(async ({ owner, root }) => {
    const signal = AbortSignal.timeout(10000);
    const spec = { launchId: "old", program: process.execPath, args: [resolve("tests/scripts/fixtures/ManagedEngineChild.ts"), root], workingDirectory: root, connectionRef: "connection-old", credentialRef: "fixture-secret-ref" };
    const birth = await owner.launch(spec, signal); await owner.stop(spec.launchId, birth.process, signal);
    const path = join(root, readdirSync(root).find((file) => file.endsWith(".birth"))!);
    writeFileSync(path, readFileSync(path, "utf8").slice(0, -1));
    await expect(owner.observe(spec.launchId, signal)).rejects.toThrow("managed_owner_request_refused");
    await expect(owner.launch({ ...spec, launchId: "new" }, signal)).rejects.toThrow("managed_owner_request_refused");
    expect(readdirSync(root).filter((file) => file.endsWith(".birth"))).toHaveLength(1);
    expect(spawnSync(binary, [join(root, "..", "source"), root], { timeout: 2000, windowsHide: true }).status).not.toBe(0);
  }), 15000);
  test("constructor and launch aliases cannot change private execution during credential resolution",()=>fixture(async({owner,root})=>{
    const lease=owner.receipt;let resolveToken!:(value:string)=>void;
    const options={binary,pipeName:`managed-owner-${lease.owner.pid}-${lease.owner.createdAt}`,privateWorkingDirectory:root,lease,credential:()=>new Promise<string>((resolve)=>{resolveToken=resolve;})};
    const client=new NativeManagedOwner(options);
    const spec={launchId:"stable-launch",program:process.execPath,args:[resolve("tests/scripts/fixtures/ManagedEngineChild.ts"),root],workingDirectory:root,connectionRef:"stable-connection",credentialRef:"stable-reference"};
    const started=client.launch(spec,AbortSignal.timeout(10000));
    options.binary=join(root,"invalid-executable.exe");options.pipeName="invalid-pipe";options.lease.owner.createdAt="1";
    spec.program=join(root,"invalid-executable.exe");spec.args.length=0;spec.connectionRef="mutated-connection";
    resolveToken("synthetic-stable-token");
    const birth=await started;expect(await client.observe("stable-launch",AbortSignal.timeout(2000))).toMatchObject({kind:"running",process:birth.process});
    await client.stop("stable-launch",birth.process,AbortSignal.timeout(3000));
  }),15000);
  test("bootstrap has a distinct client ACK and explicit release without fabricating a job or session",()=>fixture(async({owner,root})=>{
    const signal=AbortSignal.timeout(15000);const launchId="bootstrap-purpose";
    const birth=await owner.launch({launchId,program:process.execPath,args:[resolve("tests/scripts/fixtures/ManagedApiEngine.ts"),root],workingDirectory:root,connectionRef:"bootstrap-connection",credentialRef:"fixture-secret",purpose:"bootstrap"},signal);
    const retained=JSON.parse(readFileSync(join(root,"session.json"),"utf8"))as{buildId:string};
    const offer:ManagedDesktopOffer={version:1,clientTier:"api_fixture",connectionRef:"bootstrap-connection",generation:birth.generation,process:birth.process,owner:owner.receipt.owner,sourceGeneration:owner.receipt.sourceGeneration,leaseGeneration:owner.receipt.generation,artifactDigest:"b".repeat(64),buildId:retained.buildId,context:{kind:"bootstrap"}};
    let settled=false;const waiting=owner.waitDesktopAck(offer,signal).then((value)=>{settled=true;return value;});
    await owner.offerDesktop(launchId,offer,signal);await expect(owner.assertDesktopAck(offer,signal)).rejects.toThrow();expect(settled).toBe(false);
    await owner.acknowledgeDesktop(offer,signal);
    expect(await waiting).toEqual(offer);
    await expect(owner.waitDesktopAck({...offer,connectionRef:"never-published"},AbortSignal.timeout(50))).rejects.toThrow();
    expect(await owner.waitDesktopAck(offer,signal)).toEqual(offer);
    const base={receipt_id:offer.connectionRef,generation:offer.generation,deadline:Date.now()+2000};
    expect(await owner.control(launchId,{...base,request_id:"bootstrap-observe",kind:"observe"},signal)).toMatchObject({ok:true,data:{phase:"probation",accepted_user_writes:false,verification:"acknowledged"}});
    expect(await owner.control(launchId,{...base,request_id:"bootstrap-release",kind:"release"},signal)).toMatchObject({ok:true});
  }),20000);
  test.each(["cancel","provider_error"])("credential %s cannot leak diagnostics or start an engine",(mode)=>fixture(async({owner,root})=>{
    const lease=owner.receipt;const stop=new AbortController();let finish!:(value:string)=>void;
    const credential=mode==="provider_error"?async()=>{throw new Error("synthetic-private-provider-diagnostic");}:()=>new Promise<string>((resolve)=>{finish=resolve;});
    const client=new NativeManagedOwner({binary,pipeName:`managed-owner-${lease.owner.pid}-${lease.owner.createdAt}`,privateWorkingDirectory:root,lease,credential});
    const launch=client.launch({launchId:"refused-credential",program:process.execPath,args:[],workingDirectory:root,connectionRef:"refused-connection",credentialRef:"refused-reference"},stop.signal);
    if(mode==="cancel"){stop.abort();finish("synthetic-late-credential");}
    await expect(launch).rejects.toThrow("managed_owner_credential_unconfirmed");expect(readdirSync(root).some((file)=>file.startsWith("engine-"))).toBe(false);
  }));
  test.each(["digit_prefix", "torn_tail", "checksum"])("counter %s refuses reopen without rewriting a lower generation", (damage) => {
    const container = mkdtempSync(join(tmpdir(), "managed-owner-counter-")); const source = join(container, "source"); const deployment = join(container, "deployment");
    try {
      expect(spawnSync(binary, [source, deployment], { input: "RELEASE\n", timeout: 2000, windowsHide: true }).status).toBe(0);
      const path = join(source, "generation"); const original = readFileSync(path, "utf8");
      const corrupt = damage === "digit_prefix" ? "1" : damage === "torn_tail" ? `${original}COUNTER1\t2` : original.replace("COUNTER1\t1", "COUNTER1\t0");
      writeFileSync(path, corrupt);
      const result = spawnSync(binary, [source, deployment], { input: "RELEASE\n", timeout: 2000, windowsHide: true, encoding: "utf8" });
      expect(result.status).not.toBe(0); expect(result.stderr).toContain("unsupported_or_torn_counter");
      expect(readFileSync(path, "utf8")).toBe(corrupt);
    } finally { rmSync(container, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
});
