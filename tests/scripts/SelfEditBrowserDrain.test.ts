import{expect,test}from"bun:test";
import{spawnSync}from"node:child_process";
import{mkdtempSync,rmSync}from"node:fs";
import{tmpdir}from"node:os";
import{join}from"node:path";
test.skipIf(process.platform!=="win32")("native drain requires independent Host/native proof and cannot restore retired input",()=>{
  const root=mkdtempSync(join(tmpdir(),"browser-drain-contract-"));const binary=join(root,"proof.exe");
  try{const compile=spawnSync("rustc",["--edition","2021","--test","scripts/selfedit/PromotionLease.rs","-o",binary],{timeout:15000,windowsHide:true,encoding:"utf8"});if(compile.status!==0)throw new Error(compile.stderr);const proof=spawnSync(binary,["--nocapture"],{timeout:5000,env:{},windowsHide:true,encoding:"utf8"});expect(proof.status).toBe(0);expect(Number(/test result: ok\. (\d+) passed; 0 failed/.exec(proof.stdout)?.[1])).toBeGreaterThanOrEqual(4);}finally{rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
},25000);
