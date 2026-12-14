/** Test-owned measured entry. Never included by PrepareManagedDesktop or activated in normal production entry. */
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { desktopArguments,desktopRows } from "@agent-harness/api/DesktopProfile";
import { bundledOptions } from "@agent-harness/api/Modules";
import { serve,LAUNCH_TOKEN_ENV } from "@agent-harness/api/Serve";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

try{
  const input=desktopArguments(process.argv.slice(2),import.meta.dir);
  const running=await serve(input.args,process.env,line=>console.log(line),{...bundledOptions(),defaultPlugins:()=>desktopRows(input.data,import.meta.dir) as never,defaultAgentModel:"deepseek:deepseek-flash"});
  if(!running)throw new Error("canary_not_serving");
  const {host,server}=running;
  const resolved=await host.withEnv(async env=>{
    if(!env.secrets||!env.redactor)return {mounted:false,deepseekResolved:false,openrouterResolved:false,deepseekUnavailable:false,openrouterUnavailable:false,redacted:false,unknownUnavailable:false};
    const scope={tenant:host.tenant,callerId:null};
    const deepseek=await env.secrets.tryResolve("secret:env:DEEPSEEK_API_KEY",scope);
    const openrouter=await env.secrets.tryResolve("secret:env:OPENROUTER_API_KEY",scope);
    const forms=[deepseek,openrouter].flatMap(value=>value===null?[]:[value,Buffer.from(value).toString("base64"),encodeURIComponent(value),JSON.stringify(value).slice(1,-1)]);
    const redacted=forms.length>0&&forms.every(value=>!env.redactor!.scrub(value).includes(value));
    const unknownUnavailable=await env.secrets.tryResolve("secret:env:NORMAL_UNINJECTED_REF",scope)===null;
    return {mounted:true,deepseekResolved:deepseek==="NORMAL_DS_SYNTHETIC",openrouterResolved:openrouter==="NORMAL_OR_SYNTHETIC",deepseekUnavailable:deepseek===null,openrouterUnavailable:openrouter===null,redacted,unknownUnavailable};
  });
  const token=process.env[LAUNCH_TOKEN_ENV];if(!token)throw new Error("canary_authentication_missing");
  const health=await fetch(`${server.url}/healthz`,{signal:AbortSignal.timeout(3000)});
  const meta=await fetch(`${server.url}${HARNESS_PREFIX}/meta`,{headers:{authorization:`Bearer ${token}`},signal:AbortSignal.timeout(3000)});
  await writeFile(join(input.data,"normal-host-canary.json"),JSON.stringify({kind:"measured_test_normal_host_fixed_refs",modelDriven:false,modelCalls:0,...resolved,health:health.ok,authenticatedMeta:meta.ok}),{flag:"wx"});
  for(const signal of ["SIGINT","SIGTERM"] as const)process.on(signal,()=>void server.stop());
  await server.closed;
}catch{console.error("normal_host_canary_refused");process.exitCode=1;}
