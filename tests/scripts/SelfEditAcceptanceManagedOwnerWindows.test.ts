import { beforeAll, afterAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, renameSync, symlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { withTimeout } from "@agent-harness/core/Async";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
const hex = (text: string) => Buffer.from(text).toString("hex");
const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
let build: string, helper: string, client: string, roots: string, outer: string;
beforeAll(() => {
  if (process.platform !== "win32") return;
  build = mkdtempSync(join(tmpdir(), "acceptance-owner-build-")); helper = join(build, "owner.exe"); client = join(build, "desktop.exe"); roots=join(build,"roots.exe");outer=join(build,"outer.exe");
  for (const [source, output] of [["scripts/selfedit/PromotionLease.rs", helper], ["tests/scripts/fixtures/ManagedDesktopRelayProbe.rs", client], [`apps/${HARNESS_NAME}-app/src-tauri/src/supervisor.rs`,roots], ["scripts/selfedit/ManagedAcceptancePublisher.rs",outer]]) {
    const built = Bun.spawnSync(["rustc", "--edition", "2021", ...(output===roots?["--cfg","supervisor_fixture"]:[]), source!, "-o", output!], { timeout: 20000, windowsHide: true });
    if (built.exitCode !== 0) throw new Error("managed synthetic credential fixture compile refused");
  }
});
afterAll(() => { if (build) rmSync(build, { recursive: true, force: true }); });

test.skipIf(process.platform !== "win32").each(["transfer", "outer_transfer", "outer_wrong_scope", "outer_wrong_data", "outer_cancel", "data_ancestor", "data_sibling", "data_subdirectory", "data_replaced_alias", "bind_data_ancestor", "revoke", "wait_cancel", "launch_mismatch", "config_tamper", "missing_bind"] as const)("%s: retained native owner binds immutable closure and consumes synthetic credential only in exact model engine", async scenario => {
  const container = mkdtempSync(join(tmpdir(), "acceptance-owner-")), root=join(container,"private"), deployment = join(root, "deployment");
  const privateDirectory=(path:string)=>{expect(Bun.spawnSync([roots,"--create-root",path],{env:{},timeout:2000,windowsHide:true}).exitCode).toBe(0);};privateDirectory(root);
  const child = Bun.spawn([client, helper, join(root, "source"), deployment], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const reader = child.stdout.getReader(); let pending = ""; const output: string[] = [];
  const line = () => withTimeout(20, async () => {
    while (!pending.includes("\n")) { const part = await reader.read(); if (part.done) throw new Error("managed credential fixture exited"); pending += new TextDecoder().decode(part.value); if (pending.length > 65536) throw new Error("managed credential metadata bound"); }
    const end = pending.indexOf("\n"), result = pending.slice(0, end).trim(); pending = pending.slice(end + 1); output.push(result); return result;
  }, () => new Error("STALE: managed synthetic credential response"));
  const send = async (frame: string) => { child.stdin.write(`${frame}\n`); await child.stdin.flush(); return line(); };
  let closed = false;
  let publisherOuter:Bun.Subprocess<"pipe","pipe","pipe">|undefined;
  let outerReader:{read():Promise<{done?:boolean;value?:Uint8Array}>;releaseLock():void}|undefined, outerPending="";
  const outerLine=()=>withTimeout(5,async()=>{while(!outerPending.includes("\n")){const part=await outerReader!.read();if(part.done)throw new Error("synthetic outer exited");outerPending+=new TextDecoder().decode(part.value);}const end=outerPending.indexOf("\n"),value=outerPending.slice(0,end).trim();outerPending=outerPending.slice(end+1);output.push(value);return value;});
  try {
    const lease = (await line()).split(" "), sg = Number(lease[3]), dg = Number(lease[4]), pipe = lease[5]!;
    expect(lease[0]).toBe("LEASE");
    const main = (fields: string[]) => send(`MAIN ${sg} ${dg} ${hex(fields.join("\t"))}`);
    const cwd = deployment, data = join(root, "data", "engine"), directory = join(data, "acceptance");privateDirectory(join(root,"data"));privateDirectory(data);privateDirectory(directory);
    const sibling=join(root,"data","other"), alias=join(root,"data","alias");
    if(scenario==="data_sibling"||scenario==="data_replaced_alias")privateDirectory(sibling);
    if(scenario==="data_subdirectory")privateDirectory(join(data,"child"));
    if(scenario==="data_replaced_alias")symlinkSync(data,alias,"junction");
    const script = join(deployment, "engine.js"), configuration = join(directory, "configuration.json"), manifest = `${script}.manifest.json`;
    writeFileSync(script, `console.log(JSON.stringify({event:"listening",port:1,key_valid:process.env.DEEPSEEK_API_KEY==="SYNTHETIC-only-Canary",no_unrelated_env:process.env.SELF_EDIT_UNRELATED_CANARY===undefined}));process.stdin.on("data",bytes=>{for(const text of bytes.toString().trim().split("\\n")){const request=JSON.parse(text);console.log(JSON.stringify({event:"deployment_control",request_id:request.request_id,ok:true,kind:request.kind}));}});process.stdin.on("end",()=>process.exit(0));process.stdin.resume();`);
    writeFileSync(configuration, JSON.stringify({ version: 1, model: "deepseek:deepseek-flash", provider_id: "deepseek", credential_ref: "secret:env:DEEPSEEK_API_KEY", context_length: 128000, max_completion_tokens: 8192, max_output_tokens: 2048 }));
    const entry = { path: "engine.js", digest: digest(script), bytes: readFileSync(script).length }, runtime = { program: process.execPath, digest: digest(process.execPath) }, buildId = "1".repeat(40);
    writeFileSync(manifest, JSON.stringify({ version: 1, tier: "trusted_bun_script", buildId, runtime, entry, assets: [] }));
    const task = "1".repeat(64), launch = "2".repeat(64), manifestDigest = digest(manifest), configDigest = digest(configuration);
    const usesOuter=scenario.startsWith("outer_");
    if(usesOuter){publisherOuter=Bun.spawn([outer,helper,digest(helper),root,manifestDigest,configDigest,task,"synthetic"],{env:{},stdin:"pipe",stdout:"pipe",stderr:"pipe",windowsHide:true});outerReader=publisherOuter.stdout.getReader();}
    const publisher = (usesOuter?await outerLine():await send(`CANARY_PUBLISHER ${task} ${manifestDigest} ${configDigest} ${launch}`)).split(" ");
    expect(publisher[0]).toBe("PUBLISHER");
    const binding = ["ACCEPTANCE_KEY_BIND", task, launch, publisher[1]!, publisher[2]!, publisher[3]!, hex(manifest), manifestDigest, hex(runtime.program), runtime.digest, buildId, hex(entry.path), entry.digest, String(entry.bytes), hex(configuration), configDigest, hex(directory), hex(data), "0"];
    const argv = ["--no-install", "--no-env-file", script, "--data", data, "--browser-acceptance-mode", "model", "--browser-acceptance-dir", directory, "--browser-acceptance-config", configuration];
    const launchFields = ["LAUNCH_BOOTSTRAP", launch, hex(runtime.program), hex(cwd), hex("synthetic-connection"), hex("synthetic-api-token"), "", String(argv.length), ...argv.map(hex)];
    const foreign = Bun.spawnSync([helper, "--owner-request", pipe, lease[1]!, lease[2]!, "2000"], { env: {}, stdin: Buffer.from(`OWNER1\t${sg}\t${dg}\t2000\t${binding.join("\t")}`), timeout: 4000, windowsHide: true });
    expect(foreign.stdout.toString().trim()).toBe("REFUSED");
    const foreignWait = Bun.spawnSync([helper, "--owner-request", `${pipe}-acceptance-key`, lease[1]!, lease[2]!, "2000"], { env: {}, stdin: Buffer.from(`KEY_WAIT ${sg} ${dg} ${launch} 1000`), timeout: 4000, windowsHide: true });
    expect(foreignWait.stdout.toString().trim()).toBe("KEY_REFUSED");
    expect(await send(`MAIN ${sg + 1} ${dg} ${hex(binding.join("\t"))}`)).toBe("REFUSED");
    if (scenario === "config_tamper") writeFileSync(configuration, "{}");
    if (scenario === "missing_bind") expect(await main(launchFields)).toBe("REFUSED");
    else {
      const requestedBinding=[...binding];if(scenario==="bind_data_ancestor")requestedBinding[17]=hex(join(root,"data"));
      expect(await main(requestedBinding)).toBe(scenario === "config_tamper" ? "REFUSED" : "KEY_PENDING");
      if (scenario !== "config_tamper") {
        // The separate wait remains pending while the actual main owner services current custody.
        expect(await send(`KEY_WAIT_START ${sg} ${dg} ${launch} ${scenario === "wait_cancel" ? 100 : 5000}`)).toBe("WAITING");
        expect((await main(["CURRENT"])).split(" ").slice(0, 3)).toEqual(lease.slice(0, 3));
        expect((await main(["DIRECTORIES"])).startsWith("DIRECTORIES ")).toBe(true);
        if (scenario === "revoke") expect(await main(["BROWSER_REVOKE"])).toBe("BROWSER_REVOKED");
        if (scenario === "wait_cancel") expect(await send("KEY_WAIT_RESULT")).toBe("KEY_REFUSED");
        if(usesOuter){
          if(scenario==="outer_cancel")publisherOuter!.stdin.end();
          else{const directories=(await main(["DIRECTORIES"])).split(" "),dataId=(await send("CANARY_DATA_ID")).split(" ")[1];publisherOuter!.stdin.write(`ARM1 ${pipe} ${lease[1]} ${lease[2]} ${sg} ${dg} ${launch} ${scenario==="outer_wrong_scope"?"0".repeat(48):directories[3]} ${directories[4]} ${scenario==="outer_wrong_data"?"0".repeat(48):dataId} ${task} ${manifestDigest} ${configDigest}\n`);await publisherOuter!.stdin.flush();if(scenario==="outer_transfer")expect(await outerLine()).toBe("ARMED");}
        }else expect(await send("ARM_CANARY")).toBe("ARMED");
        const outerRefused=usesOuter&&scenario!=="outer_transfer";
        if (scenario !== "wait_cancel") expect(await send("KEY_WAIT_RESULT")).toBe(scenario === "revoke" || scenario==="bind_data_ancestor" || outerRefused ? "KEY_REFUSED" : "KEY_READY");
        expect(await main(binding)).toBe("REFUSED");
        if (scenario === "launch_mismatch") { const wrong = [...launchFields]; wrong[wrong.length - 1] = hex(script); expect(await main(wrong)).toBe("REFUSED"); }
        if(scenario.startsWith("data_")){
          if(scenario==="data_replaced_alias"){expect(()=>renameSync(data,join(root,"data","moved"))).toThrow();rmdirSync(alias);symlinkSync(sibling,alias,"junction");}
          const wrongData=scenario==="data_ancestor"?join(root,"data"):scenario==="data_sibling"?sibling:scenario==="data_subdirectory"?join(data,"child"):alias;
          const wrong=[...launchFields];wrong[12]=hex(wrongData);expect(await main(wrong)).toBe("REFUSED");
          expect((await main(["OBSERVE",launch]))).toBe("REFUSED"); // no birth/job was minted
        }
        const started = (await main(launchFields)).split(" ");
        if (scenario === "revoke" || scenario === "wait_cancel" || scenario === "launch_mismatch" || scenario.startsWith("data_") || scenario==="bind_data_ancestor" || outerRefused) expect(started).toEqual(["REFUSED"]);
        else {
          expect(started[0]).toBe("STARTED");
          expect(JSON.parse(Buffer.from(started[4]!, "hex").toString())).toEqual({ event: "listening", port: 1, key_valid: true, no_unrelated_env: true });
          if(publisherOuter){publisherOuter.stdin.write("FINISH\n");await publisherOuter.stdin.flush();expect(await outerLine()).toBe("OUTER_CLOSED");expect(await withTimeout(3,()=>publisherOuter!.exited)).toBe(0);expect(await new Response(publisherOuter.stderr).text()).toBe("");}
          expect(await main(["ACCEPTANCE_KEY_BIND", ...binding.slice(1)])).toBe("REFUSED");
          expect(await send("CLOSE_EMPTY")).toBe("CLEAN");
          expect((await main(["STOP", launch, started[2]!, started[3]!])).startsWith("STOPPED ")).toBe(true);
          expect((await main(["OBSERVE", launch])).startsWith("STOPPED ")).toBe(true);
        }
      }
    }
    // The native test desktop checks actual SHUTDOWN=CLOSED and awaits its retained
    // helper child before returning. It never substitutes its own exit for that proof.
    child.stdin.end(); expect(await withTimeout(5, () => child.exited)).toBe(0); closed = true;
    if(publisherOuter&&scenario!=="outer_transfer"){expect(await withTimeout(3,()=>publisherOuter!.exited)).toBe(1);const text=await new Response(publisherOuter.stderr).text();output.push(text);expect(text.trim()).toBe("acceptance_outer_refused");}
    for (const text of [...output, ...readdirSync(deployment).filter(name => name.endsWith(".birth")).map(name => readFileSync(join(deployment, name), "utf8"))]) {
      expect(text.includes("SYNTHETIC-only-Canary")).toBe(false);
      expect(text.includes(Buffer.from("SYNTHETIC-only-Canary").toString("hex"))).toBe(false);
    }
  } finally {
    if (!closed && child.exitCode === null) child.stdin.end();
    if (child.exitCode === null) await Promise.race([child.exited, Bun.sleep(5000).then(() => child.kill())]);
    reader.releaseLock();
    if(publisherOuter?.exitCode===null){publisherOuter.kill();await publisherOuter.exited;}outerReader?.releaseLock();
    if (child.exitCode !== null) rmSync(container, { recursive: true, force: true });
  }
}, 30000);
