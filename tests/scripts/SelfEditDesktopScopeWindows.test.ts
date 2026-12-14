import {afterAll,beforeAll,expect,test}from"bun:test";
import{spawnSync}from"node:child_process";
import{mkdtempSync,rmSync,existsSync}from"node:fs";
import{tmpdir}from"node:os";
import{join,resolve}from"node:path";
import{createHash}from"node:crypto";
const hex=(text:string)=>Buffer.from(text).toString("hex");const key=(text:string)=>createHash("sha256").update(text).digest("hex");
let build:string;let ownerBinary:string;let clientBinary:string;let controllerBinary:string;
beforeAll(()=>{if(process.platform!=="win32")return;build=mkdtempSync(join(tmpdir(),"desktop-scope-build-"));
for(const[name,source]of[["owner","scripts/selfedit/PromotionLease.rs"],["client","tests/scripts/fixtures/ManagedDesktopRelayProbe.rs"],["controller","tests/scripts/fixtures/ManagedController.rs"]]){const binary=join(build,`${name}.exe`);const result=spawnSync("rustc",["--edition","2021",source!,"-o",binary],{timeout:15000,windowsHide:true,encoding:"utf8"});if(result.status!==0)throw new Error(result.stderr);if(name==="owner")ownerBinary=binary;else if(name==="client")clientBinary=binary;else controllerBinary=binary;}});
afterAll(()=>{if(build)rmSync(build,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
test.skipIf(process.platform!=="win32")("actual controller BEGIN and desktop rebind refresh custody while old lease, endpoint and root identities refuse",async()=>{
 const container=mkdtempSync(join(tmpdir(),"desktop-scope-"));const root=join(container,"deployment");const child=Bun.spawn([clientBinary,ownerBinary,join(container,"source"),root],{env:{},stdin:"pipe",stdout:"pipe",stderr:"pipe"});const reader=child.stdout.getReader();let pending="";
 const line=async()=>{const deadline=Date.now()+10000;while(!pending.includes("\n")){const chunk=await Promise.race([reader.read(),Bun.sleep(Math.max(1,deadline-Date.now())).then(()=>{throw new Error("STALE: desktop scope fixture");})]);if(chunk.done)throw new Error("desktop_scope_fixture_exited");pending+=new TextDecoder().decode(chunk.value);}const end=pending.indexOf("\n");const value=pending.slice(0,end).trim();pending=pending.slice(end+1);return value;};
 const send=async(frame:string)=>{child.stdin.write(`${frame}\n`);await child.stdin.flush();return line();};
 try{
  const receipt=(await line()).split(" ");expect(receipt[0]).toBe("LEASE");const oldSg=receipt[3]!;const oldDg=receipt[4]!;const pipe=receipt[5]!;
  const main=(sg:string,dg:string,fields:string[])=>send(`MAIN ${sg} ${dg} ${hex(fields.join("\t"))}`);
  const controller=key("controller");const args=[pipe,receipt[1]!,receipt[2]!,oldSg,oldDg,key("job"),key("deployment"),root];
  expect(await main(oldSg,oldDg,["CONTROLLER_START",controller,hex(controllerBinary),hex(root),String(args.length),...args.map(hex),hex("fixture-prepared")])).toStartWith("CONTROLLER ");
  expect(await send(`WAIT ${controller} READY`)).toStartWith("CONTROLLER ");
  expect(await main(oldSg,oldDg,["CONTROLLER_BOOTSTRAP",controller,hex("fixture-bootstrapped")])).toStartWith("CONTROLLER ");expect(await send(`WAIT ${controller} BOOTSTRAPPED`)).toStartWith("CONTROLLER ");
  const end=Date.now()+3000;while(!existsSync(join(root,"controller-descendant.ready"))&&Date.now()<end)await Bun.sleep(10);expect(existsSync(join(root,"controller-descendant.ready"))).toBe(true);
  const current=(await main(oldSg,oldDg,["CURRENT"])).split(" ");const sg=current[3]!;const dg=current[4]!;expect(Number(sg)).toBeGreaterThan(Number(oldSg));expect(Number(dg)).toBeGreaterThan(Number(oldDg));
  const launch=key("engine");const connection="native:scope-fixture";
  const started=(await main(sg,dg,["LAUNCH_BOOTSTRAP",launch,hex(process.execPath),hex(root),hex(connection),hex("synthetic-desktop-private"),"","2",hex(resolve("tests/scripts/fixtures/ManagedApiEngine.ts")),hex(root)])).split(" ");expect(started[0]).toBe("STARTED");
  expect(await main(sg,dg,["OFFER",launch,"bootstrap","a".repeat(64),hex("fixture"),"","","","","",""])).toBe("OFFERED");
  expect(await main(sg,dg,["CLIENT_REBIND"])).toBe("CLIENT_BOUND");
  expect(await main(sg,dg,["CLIENT_ACK",hex(connection),started[1]!,started[2]!,started[3]!])).toStartWith("ACK ");
  const release={request_id:"scope-release",receipt_id:connection,generation:Number(started[1]),deadline:Date.now()+5000,kind:"release"};expect(await main(sg,dg,["CONTROL",launch,release.request_id,hex(JSON.stringify(release))])).toStartWith("CONTROL ");
  expect(await main(sg,dg,["BROWSER_ROTATE"])).toBe("BROWSER_ROTATED");
  const binding=[hex(connection),started[1]!,started[2]!,started[3]!];expect(await main(oldSg,oldDg,["BROWSER_PRIVATE",...binding])).toBe("REFUSED");
  expect(await send(`CUSTODY ${connection} ${started[1]} ${started[2]} ${started[3]} valid`)).toBe("PRIVATE");
  for(const flag of["wrong_owner","wrong_root"])expect(await send(`CUSTODY ${connection} ${started[1]} ${started[2]} ${started[3]} ${flag}`)).toBe("REFUSED");
  expect(await send(`CUSTODY stale-reference ${started[1]} ${started[2]} ${started[3]} valid`)).toBe("REFUSED");
  expect(await send(`CUSTODY ${connection} ${Number(started[1])+1} ${started[2]} ${started[3]} valid`)).toBe("REFUSED");
  expect(await send(`CUSTODY ${connection} ${started[1]} ${started[2]} ${BigInt(started[3]!)+1n} valid`)).toBe("REFUSED");
 }finally{child.stdin.write("QUIT\n");await child.stdin.flush();child.stdin.end();await Promise.race([child.exited,Bun.sleep(10000).then(()=>{throw new Error("STALE: desktop scope shutdown");})]);expect(child.exitCode).toBe(0);reader.releaseLock();rmSync(container,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
},30000);
