import { beforeAll,afterAll,expect,test } from "bun:test";
import { mkdtempSync,mkdirSync,copyFileSync,readFileSync,writeFileSync,existsSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash,randomBytes } from "node:crypto";
import { withTimeout,selfEditDeploymentId } from "@agent-harness/core";
import { parseManagedDirectories } from "../../scripts/selfedit/ManagedOwner";
import { desktopControllerRecordSchema } from "../../scripts/selfedit/DesktopController";
import { ManagedSidecarManager,managedDesktopOffer,type ManagedDesktopPort } from "@agent-harness/app/sidecar/Managed";

const hex=(text:string)=>Buffer.from(text).toString("hex"),unhex=(text:string)=>Buffer.from(text,"hex").toString("utf8");
const digest=(path:string)=>createHash("sha256").update(readFileSync(path)).digest("hex"),key=(value:string)=>createHash("sha256").update(value).digest("hex");
let build:string,helper:string,client:string,roots:string,outerFixture:string;
const compilerEnv={SystemRoot:"C:/WINDOWS",PATH:"C:/Users/PC/.cargo/bin;C:/WINDOWS/system32;C:/Program Files/Git/cmd"};
beforeAll(()=>{
  if(process.platform!=="win32")return;
  build=mkdtempSync(join(tmpdir(),"normal-owned-build-"));helper=join(build,"owner.exe");client=join(build,"client.exe");roots=join(build,"roots.exe");outerFixture=join(build,"outer.exe");
  for(const [source,output]of[["scripts/selfedit/PromotionLease.rs",helper],["tests/scripts/fixtures/ManagedDesktopRelayProbe.rs",client],["tests/scripts/fixtures/ManagedEngineProbe.rs",roots],["tests/scripts/fixtures/NormalProviderOuterFixture.rs",outerFixture]]){
    const built=Bun.spawnSync(["rustc","--edition","2021",source!,"-o",output!],{env:compilerEnv,timeout:25000,windowsHide:true});if(built.exitCode!==0)throw new Error("normal_owned_probe_compile_refused");
  }
  for(const [source,role]of[["scripts/selfedit/DesktopControllerEntry.ts","driver"],["tests/fixtures/normal-provider/Engine.ts","engine"]]){
    mkdirSync(join(build,role!));const built=Bun.spawnSync([process.execPath,"--no-install","--no-env-file","scripts/BuildSidecar.ts",source!,join(build,role!,`${role}.js`),"--script","--minify"],{env:compilerEnv,timeout:35000,windowsHide:true});if(built.exitCode!==0)throw new Error("normal_owned_bundle_refused");
  }
},90000);
afterAll(()=>{if(build)rmSync(build,{recursive:true,force:true,maxRetries:10,retryDelay:200});});

test.skipIf(process.platform!=="win32").each(["host","missing_refs","wrong_data","wrong_closure","revoke","wait_timeout"] as const)("%s: actual normal owner binds a measured synthetic Host and refuses replay",async scenario=>{
  const container=mkdtempSync(join(tmpdir(),"normal-owned-")),root=join(container,"private");
  const create=(path:string)=>{expect(Bun.spawnSync([roots,"--create-root",path],{env:compilerEnv,timeout:3000,windowsHide:true}).exitCode).toBe(0);};create(root);
  const deployment=join(root,"deployment"),data=join(root,"data");create(data);create(join(root,"runtime"));copyFileSync(process.execPath,join(root,"runtime/bun.exe"));copyFileSync(outerFixture,join(root,"normal-outer.exe"));
  const load=(role:"driver"|"engine")=>{
    create(join(root,role));const input=JSON.parse(readFileSync(join(build,role,`${role}.js.manifest.json`),"utf8"));copyFileSync(join(build,role,`${role}.js`),join(root,role,`${role}.js`));
    for(const asset of input.assets){mkdirSync(join(root,role,asset.path,".."),{recursive:true});copyFileSync(join(build,role,asset.path),join(root,role,asset.path));}
    const assets=[...input.assets];if(role==="engine")for(const name of ["model_labs.yaml","model_providers.yaml","system_prompt.md"]){copyFileSync(join("config",name),join(root,role,name));assets.push({path:name,digest:digest(join(root,role,name)),bytes:readFileSync(join(root,role,name)).length});}
    return {program:join(root,"runtime/bun.exe"),programDigest:digest(process.execPath),script:join(root,role,`${role}.js`),scriptDigest:input.entry.digest as string,assets,buildId:input.buildId as string};
  };
  const driver=load("driver"),engine=load("engine");
  const file=(path:string)=>({path,digest:digest(join(root,path)),bytes:readFileSync(join(root,path)).length});
  const manifest=join(root,"normal-engine.json"),normal={version:1,kind:"normal_desktop_engine",buildId:engine.buildId,outer:file("normal-outer.exe"),runtime:file("runtime/bun.exe"),entry:file("engine/engine.js"),assets:engine.assets.map((value:{path:string;digest:string;bytes:number})=>({...value,path:`engine/${value.path}`})),references:["deepseek_env","openrouter_env"]};writeFileSync(manifest,JSON.stringify(normal));
  const child=Bun.spawn([client,helper,join(root,"source"),deployment],{env:compilerEnv,stdin:"pipe",stdout:"pipe",stderr:"pipe",windowsHide:true});
  const reader=child.stdout.getReader();let pending="";const output:string[]=[];
  const line=()=>withTimeout(30,async()=>{while(!pending.includes("\n")){const part=await reader.read();if(part.done)throw new Error("normal_owned_client_exited");pending+=new TextDecoder().decode(part.value);if(pending.length>65536)throw new Error("normal_owned_output_bound");}const at=pending.indexOf("\n"),value=pending.slice(0,at).trim();pending=pending.slice(at+1);output.push(value);return value;},()=>new Error("STALE: normal owned metadata"));
  const send=async(frame:string)=>{child.stdin.write(`${frame}\n`);await child.stdin.flush();return line();};
  let outer:Bun.Subprocess<"pipe","pipe","pipe">|undefined,manager:ManagedSidecarManager|undefined,closed=false;
  try{
    const lease=(await line()).split(" "),sg=Number(lease[3]),dg=Number(lease[4]),pipe=lease[5]!;expect(lease[0]).toBe("LEASE");
    const main=(fields:string[])=>send(`MAIN ${sg} ${dg} ${hex(fields.join("\t"))}`);
    const nativeRoots=(await main(["ROOTS"])).split(" "),directories=parseManagedDirectories(await main(["DIRECTORIES"]));
    const resource={pipeName:pipe,owner:{pid:Number(lease[1]),createdAt:lease[2]!},sourceRoot:unhex(nativeRoots[1]!),deploymentRoot:unhex(nativeRoots[2]!),sourceFileId:nativeRoots[3],deploymentFileId:nativeRoots[4],sourceGeneration:sg,generation:dg,sourceDirectoryFileId:directories.sourceDirectoryFileId,deploymentDirectoryFileId:directories.deploymentDirectoryFileId,deploymentId:selfEditDeploymentId(directories.deploymentDirectoryFileId)};
    const installed=(value:typeof engine)=>({program:value.program,programDigest:value.programDigest,script:value.script,scriptDigest:value.scriptDigest,assets:value.assets});
    const common={version:1,tier:"trusted_bun_script",clientTier:"desktop",helper:{program:helper,digest:digest(helper)},driver:installed(driver),engine:installed(engine),resource};
    const prepared={...common,stage:{kind:"prepared"}};const checked=desktopControllerRecordSchema.safeParse(prepared);
    if(!checked.success)throw new Error(`normal_test_record_invalid:${checked.error.issues.map(issue=>issue.path.join(".")).join(",")}`);
    const controllerId="normal-owned-controller",controllerKey=key(controllerId),controllerArgs=["--no-install","--no-env-file",driver.script];
    const controller=(await main(["CONTROLLER_START",controllerKey,hex(driver.program),hex(deployment),String(controllerArgs.length),...controllerArgs.map(hex),hex(JSON.stringify({...common,stage:{kind:"prepared"}}))])).split(" ");expect(controller[0]).toBe("CONTROLLER");expect(await send(`NORMAL_CONTROLLER_WAIT ${controllerKey} READY`)).toStartWith("CONTROLLER ");
    const nonce=randomBytes(32).toString("hex"),launchId="normal-owned-engine",launchKey=key(launchId),manifestDigest=digest(manifest);
    outer=Bun.spawn([join(root,"normal-outer.exe"),helper,root,nonce,manifestDigest,...(scenario==="missing_refs"?["empty"]:[])],{env:compilerEnv,stdin:"pipe",stdout:"pipe",stderr:"pipe",windowsHide:true});const outerReader=outer.stdout.getReader();let outerPending="";
    const outerLine=()=>withTimeout(5,async()=>{while(!outerPending.includes("\n")){const part=await outerReader.read();if(part.done)throw new Error("normal_test_outer_exited");outerPending+=new TextDecoder().decode(part.value);}const at=outerPending.indexOf("\n"),value=outerPending.slice(0,at).trim();outerPending=outerPending.slice(at+1);output.push(value);return value;});
    const pub=(await outerLine()).split(" ");expect(pub[0]).toBe("PUBLISHER");
    const binding=["NORMAL_PROVIDER_BIND",nonce,launchKey,pub[1]!,pub[2]!,pub[3]!,pub[4]!,pub[5]!,hex(manifest),manifestDigest,engine.buildId,"deepseek_env,openrouter_env",hex(data),...[normal.outer,normal.runtime,normal.entry].flatMap(value=>[hex(value.path),value.digest,String(value.bytes)]),String(normal.assets.length),...normal.assets.flatMap((value:{path:string;digest:string;bytes:number})=>[hex(value.path),value.digest,String(value.bytes)])];
    const foreign=Bun.spawnSync([helper,"--owner-request",pipe,lease[1]!,lease[2]!,"2000"],{env:compilerEnv,stdin:Buffer.from(`OWNER1\t${sg}\t${dg}\t2000\t${binding.join("\t")}`),timeout:4000,windowsHide:true});expect(foreign.stdout.toString().trim()).toBe("REFUSED");
    if(scenario==="wrong_closure"){const bad=[...binding];bad[9]="0".repeat(64);expect(await main(bad)).toBe("REFUSED");expect(await main(binding)).toBe("REFUSED");}
    else{
      expect(await main(binding)).toBe("NORMAL_KEY_PENDING");expect(await send(`NORMAL_WAIT_START ${sg} ${dg} ${launchKey} ${scenario==="wait_timeout"?100:8000}`)).toBe("WAITING");expect(await main(["CURRENT"])).toBe(`LEASE ${lease[1]} ${lease[2]} ${sg} ${dg}`);
      if(scenario==="revoke")expect(await main(["BROWSER_REVOKE"])).toBe("BROWSER_REVOKED");
      if(scenario==="wait_timeout")expect(await send("KEY_WAIT_RESULT")).toBe("NORMAL_KEY_REFUSED");
      const dataId=Bun.spawnSync([roots,"--file-identity",data],{env:compilerEnv,timeout:3000,windowsHide:true}).stdout.toString().trim();outer.stdin.write(`ARM ${pipe} ${lease[1]} ${lease[2]} ${sg} ${dg} ${launchKey} ${directories.sourceDirectoryFileId} ${directories.deploymentDirectoryFileId} ${dataId}\n`);await outer.stdin.flush();expect(await outerLine()).toBe("ARMED");
      if(scenario!=="wait_timeout")expect(await send("KEY_WAIT_RESULT")).toBe(scenario==="revoke"?"NORMAL_KEY_REFUSED":scenario==="missing_refs"?"NORMAL_KEY_UNAVAILABLE":"NORMAL_KEY_READY");expect(await main(binding)).toBe("REFUSED");
      const argv=["--no-install","--no-env-file",engine.script,"--data",scenario==="wrong_data"?root:data],connectionRef="native:normal-owned",token="agha_launch_normal_owned_canary";
      const launch=["LAUNCH_BOOTSTRAP",launchKey,hex(engine.program),hex(deployment),hex(connectionRef),hex(token),"",String(argv.length),...argv.map(hex)];
      const started=(await main(launch)).split(" ");
      if(scenario!=="host"&&scenario!=="missing_refs"){expect(started[0]).toBe("REFUSED");const correct=[...launch];correct[correct.length-1]=hex(data);expect(await main(correct)).toBe("REFUSED");expect(await main(["OBSERVE",launchKey])).toBe("REFUSED");}
      else{
        expect(started[0]).toBe("STARTED");const processIdentity={pid:Number(started[2]),createdAt:started[3]!},generation=Number(started[1]);
        const stage={kind:"bootstrapped",previous:{launchId,connectionRef,process:processIdentity,generation,credentialRef:"private:normal-bootstrap",artifactDigest:engine.scriptDigest,buildId:engine.buildId},controller:{launchId:controllerId,process:{pid:Number(controller[2]),createdAt:controller[3]},generation:Number(controller[1])}};
        expect(await main(["CONTROLLER_BOOTSTRAP",controllerKey,hex(JSON.stringify({...common,stage}))])).toStartWith("CONTROLLER ");expect(await send(`NORMAL_CONTROLLER_WAIT ${controllerKey} BOOTSTRAPPED`)).toStartWith("CONTROLLER ");expect(await main(["OFFER",launchKey,"bootstrap",engine.scriptDigest,hex(engine.buildId),"","","","","",""])).toBe("OFFERED");
        const offer=managedDesktopOffer(JSON.parse(unhex((await main(["CLIENT_OFFER"])).slice(6)))),fields=[hex(connectionRef),String(generation),String(processIdentity.pid),processIdentity.createdAt];
        const port:ManagedDesktopPort={bootstrap:async()=>offer,resolve:async()=>{const result=(await main(["CLIENT_CONNECTION",...fields])).split(" ");if(result[0]!=="CONNECTION")throw new Error("normal_connection_refused");return {baseUrl:`http://127.0.0.1:${JSON.parse(unhex(result[1]!)).port}`,token:unhex(result[2]!)};},observe:async()=>{const result=(await main(["CLIENT_OBSERVE",...fields])).split(" "),state=JSON.parse(unhex(result[2]!));return {phase:state.data.phase,acceptedUserWrites:state.data.accepted_user_writes,releaseConfirmed:result[1]==="1"};},acknowledge:async()=>{expect(await main(["CLIENT_ACK",...fields])).toStartWith("ACK ");return {connectionRef,generation,process:processIdentity,context:offer.context};},shutdown:async()=>{throw new Error("test_owns_shutdown")}};
        manager=new ManagedSidecarManager(port);await manager.start();
        const proof=await withTimeout(10,async()=>{const path=join(data,"normal-host-canary.json");while(!existsSync(path))await Bun.sleep(20);return JSON.parse(readFileSync(path,"utf8"));},()=>new Error("STALE: normal Host canary"));const missing=scenario==="missing_refs";expect(proof).toEqual({kind:"measured_test_normal_host_fixed_refs",modelDriven:false,modelCalls:0,mounted:true,deepseekResolved:!missing,openrouterResolved:!missing,deepseekUnavailable:missing,openrouterUnavailable:missing,redacted:!missing,unknownUnavailable:true,health:true,authenticatedMeta:true});
        // The native launch protocol replays the same retained receipt, without a new fetch or process.
        expect(await main(launch)).toBe(started.join(" "));expect(await main(["OBSERVE",launchKey])).toStartWith(`RUNNING ${generation} ${processIdentity.pid} ${processIdentity.createdAt} `);
        await manager.close();manager=undefined;
      }
      outer.stdin.write("FINISH\n");outer.stdin.end();expect(await outerLine()).toBe("CLOSED");expect(await outer.exited).toBe(0);outerReader.releaseLock();
    }
    for(const secret of ["NORMAL_DS_SYNTHETIC","NORMAL_OR_SYNTHETIC"]){expect(output.some(value=>value.includes(secret)||value.includes(Buffer.from(secret).toString("hex")))).toBe(false);}
    child.stdin.write("QUIT\n");child.stdin.end();expect(await withTimeout(12,()=>child.exited)).toBe(0);closed=true;reader.releaseLock();
  }finally{
    await manager?.close();if(outer&&outer.exitCode===null){outer.stdin.end();try{await withTimeout(3,()=>outer!.exited);}catch{outer.kill();await outer.exited;}}if(child.exitCode===null){child.stdin.write("QUIT\n");child.stdin.end();await withTimeout(15,()=>child.exited);}if(closed)rmSync(container,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
},90000);
