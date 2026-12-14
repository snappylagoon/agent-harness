import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {probe, spawn} from '@microsoft/mxc-sdk/v1';
const sdk = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(sdk), runtime = path.join(root, 'runtime');
const scratch = path.join(root, 'scratch');
fs.mkdirSync(scratch, {recursive:true});
const outside = path.join(root, 'outside.txt');
fs.writeFileSync(outside, 'synthetic-only');
const results = [];
const started = performance.now();
const progress = text => console.log(`[${((performance.now()-started)/1000).toFixed(1)}s] ${text}`);
const heartbeat = setInterval(()=>progress('fixed native UI differential active'),2000);
try {
  // Both variants preserve external UI-object blocking. They omit global-atom
  // blocking only for fixed native diagnostics; no browser or input code runs.
  for (const desktopSystemControl of [false, true]) {
    let child;
    const request = {
      command: `"${path.join(runtime,'node.exe')}" --preserve-symlinks --preserve-symlinks-main "${path.join(sdk,'Station.cjs')}" "${outside}"`,
      containerName:'agent-harness-native-startup-339414578e92-'+crypto.randomUUID(),
      workingDirectory:scratch,
      environment:{SystemRoot:process.env.SystemRoot, USERPROFILE:scratch, APPDATA:scratch, LOCALAPPDATA:scratch, TEMP:scratch, TMP:scratch},
      inheritDefaultEnvironment:false,
      containment:{type:'processcontainer',config:{ui:{isolation:'handles',desktopSystemControl,systemSettings:'none',ime:false}}},
      filesystem:{readonlyPaths:[runtime,sdk],readwritePaths:[scratch],clearPolicyOnExit:true},
      network:{egress:{default:'deny'},ingress:{default:'deny',hostLoopback:'deny'}},
      ui:{disable:false,clipboard:'none',allowInputInjection:false},timeoutMs:10000,
    };
    const capability = probe(request);
    if(capability.tier!=='base-container'||capability.needsDaclAugmentation||capability.error||capability.warnings.length) throw new Error('Required nondegraded native backend unavailable: '+JSON.stringify(capability));
    progress('starting handles mode desktopSystemControl='+desktopSystemControl);
    try {
      child=await spawn(request,{telemetry:{enabled:false}});
      let output='',errors='';
      const read=(stream,stderr)=>new Promise((resolve,reject)=>{
        stream.on('data',data=>{if(output.length+errors.length+data.length>32768){child.kill();reject(new Error('Output bound'));return;} if(stderr)errors+=data;else output+=data;});
        stream.once('end',resolve);stream.once('error',reject);
      });
      const streams=[read(child.standardOutput,false),read(child.standardError,true)];
      const result=await child.wait(); await Promise.all(streams);
      if(result.exitCode!==0||result.timedOut||child.warnings.length||!output.includes('FIXED_NATIVE_COMPLETE')||!output.includes('outside_read_denied='))throw new Error(JSON.stringify({result,output,errors,warnings:child.warnings}));
      const operations=output.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
      if(operations.length!==2)throw new Error('Missing native observations');
      const receipt={mode:'handles',desktopSystemControl,result,operations,outsideReadDenied:true,stderr:errors,warnings:child.warnings};
      results.push(receipt);progress(JSON.stringify(receipt));
    } finally {if(child){child.kill();await child.wait();child.dispose();}}
  }
  fs.writeFileSync(path.join(root,'differential-receipt.json'),JSON.stringify(results,null,2));
} finally {
  clearInterval(heartbeat);fs.unlinkSync(outside);progress('SDK owned children waited/disposed; synthetic canary removed');
}
