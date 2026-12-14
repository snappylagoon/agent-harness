import { expect,test } from "bun:test";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test.skipIf(process.platform!=="win32").each([
  ["transfer","NORMAL_PRIVATE_CUSTODY_CONFIRMED"], ["stale","NORMAL_PRIVATE_CUSTODY_CONFIRMED"],
  ["cancel","INPUT_CANCEL_TIMEOUT_REFUSED"], ["timeout","INPUT_CANCEL_TIMEOUT_REFUSED"],
  ["trailing","STRICT_FRAME_REFUSED"], ["unknown_ref","STRICT_FRAME_REFUSED"],
  ["oversize","STRICT_FRAME_REFUSED"], ["owner_exit","OWNER_EXIT_REFUSED"],
] as const)("%s: fixed normal publisher checks actual roles and protected input",(scenario,result)=>{
  const root=mkdtempSync(join(tmpdir(),"normal-provider-"));
  try{
    const program=join(root,"normal-probe.exe");
    const build=Bun.spawnSync(["rustc","--edition","2021","tests/scripts/fixtures/NormalProviderProbe.rs","-o",program],{timeout:25000,windowsHide:true});
    if(build.exitCode!==0)throw new Error("normal_probe_compile_refused");
    const run=Bun.spawnSync([program,scenario],{env:{},timeout:12000,windowsHide:true});
    expect(run.stderr.toString()).toBe("");expect(run.exitCode).toBe(0);expect(run.stdout.toString().trim()).toBe(result);
    for(const text of ["NORMAL_DS_SYNTHETIC","NORMAL_OR_SYNTHETIC"]){for(const output of [run.stdout,run.stderr]){expect(output.includes(Buffer.from(text))).toBe(false);expect(output.includes(Buffer.from(Buffer.from(text).toString("hex")))).toBe(false);}}
  }finally{rmSync(root,{recursive:true,force:true});}
},40000);
