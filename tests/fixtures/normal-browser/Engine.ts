/** Test-owned normal Host adapter. No fixture grants, receipt injection, production entry condition or real model request. */
import { join,resolve } from "node:path";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { AiCallerKind,AiErrorCode,withTimeout } from "@agent-harness/core";
import { textSelection } from "@agent-harness/core/generation";
import { serve,LAUNCH_TOKEN_ENV } from "@agent-harness/api/Serve";
import { desktopArguments,desktopRows } from "@agent-harness/api/DesktopProfile";
import { bundledOptions } from "@agent-harness/api/Modules";
import { resolveModel } from "@agent-harness/plugin-providers";
import { ScriptedBinding } from "@agent-harness/plugin-providers/Fake";
import { updateSessionTypeSettings,defaultContentHash } from "@agent-harness/sessions/services";
import { browserActionToolView } from "@agent-harness/plugin-browser-tools";
import { BrowserConsentState } from "@agent-harness/protocol/BrowserAutomation";

const origin="https://example.com",url=`${origin}/`,model="normal-consent-test:fixed";
const tools=["browser_open","browser_snapshot","browser_screenshot","browser_capture_get","browser_close"];
const started=Date.now();let step="initializing",directory:string|null=null,running:Awaited<ReturnType<typeof serve>>=null;
const progress=(value:string)=>{step=value;console.log(JSON.stringify({event:"normal_browser_canary_progress",step,elapsedMs:Date.now()-started}));};
const heartbeat=setInterval(()=>console.log(JSON.stringify({event:"normal_browser_canary_heartbeat",step,elapsedMs:Date.now()-started})),10000);
const stringField=(value:Record<string,unknown>,name:string)=>{const field=value[name];if(typeof field!=="string"||!field||field.length>4096)throw Error("normal_browser_projection_refused");return field;};
const numberField=(value:Record<string,unknown>,name:string)=>{const field=value[name];if(typeof field!=="number"||!Number.isSafeInteger(field)||field<1)throw Error("normal_browser_projection_refused");return field;};
try{
  const input=desktopArguments(process.argv.slice(2),import.meta.dir);directory=resolve(input.data,"normal-browser-proof");await mkdir(directory,{recursive:true});
  const file=(name:string)=>join(directory!,name),publish=(name:string,value:unknown)=>writeFile(file(name),JSON.stringify(value),{flag:"wx"});
  const sentinel=(name:string)=>withTimeout(90,async signal=>{while(!await Bun.file(file(name)).exists()){signal.throwIfAborted();await Bun.sleep(100);}signal.throwIfAborted();});
  progress("serving");
  running=await serve(input.args,process.env,line=>console.log(line),{...bundledOptions(),defaultAgentModel:model,defaultPlugins:()=>[...desktopRows(input.data,import.meta.dir),{id:"normal-consent-test-provider",module:"@agent-harness/plugin-providers/Fake",options:{id:"normal-consent-test",model:"fixed",cycle:false,replies:["synthetic adapter idle"]}}] as never});
  if(!running)throw Error("normal_browser_host_missing");const {host}=running;
  const token=process.env[LAUNCH_TOKEN_ENV];if(!token)throw Error("normal_browser_auth_missing");
  const authenticated=await host.authenticate({kind:"bearer",token});if(!authenticated.ok||authenticated.caller.kind!==AiCallerKind.User||authenticated.tenant!==host.tenant)throw Error("normal_browser_person_refused");const caller=authenticated.caller;
  progress("old_data_read_write");
  const old=JSON.parse(await readFile(join(input.data,"r7-seed.json"),"utf8")) as {sessionId:string;callerId:string;title:string};
  if(!/^[a-f0-9-]{36}$/.test(old.sessionId)||old.callerId!==caller.id||old.title!=="Old main rollback fixture")throw Error("normal_old_data_binding_refused");
  const before=await host.getSession({caller,sessionId:old.sessionId}),oldTranscript=await host.getTranscript({caller,sessionId:old.sessionId,limit:100});
  if(before.session.title!==old.title||!JSON.stringify(oldTranscript).includes("R7 old-main-created synthetic transcript; preserve this exact record."))throw Error("normal_old_data_read_refused");
  await host.updateSession({caller,sessionId:old.sessionId,title:"New normal Host changed this synthetic title"});
  await publish("new-host-data-proof.json",{oldSessionId:old.sessionId,callerContinuity:true,oldTranscriptReadable:true,newNormalHostWrite:true,paidModelCalls:0});
  await host.withEnv(env=>updateSessionTypeSettings(env,{caller,code:"chat",config:{operations:{title:{enabled:false},memory:{enabled:false,operations:{recall:{enabled:false}}}}}}));
  const {session}=await host.createSession({caller,title:"Normal browser consent proof"});
  await host.updateSessionSettings({caller,sessionId:session.id,config:{agent:{generation:{text:textSelection({model,maxOutputTokens:128})},permissions:{mode:"manual",allow:tools},tools:{enabled:tools,maxConcurrent:1,maxAttempts:1},budget:{maxSteps:3,maxSeconds:45,maxTotalTokens:10000}}}});
  let syntheticCalls=0,activeCallId:string|null=null,activeTool:{name:string;input:Record<string,unknown>}|null=null;
  const reply=(request:Parameters<ScriptedBinding["generate"]>[0])=>new ScriptedBinding(activeCallId&&activeTool&&!JSON.stringify(request.messages).includes(`"tool_call_id":"${activeCallId}"`)?[{tools:[{id:activeCallId,...activeTool}]}]:["Synthetic adapter step complete; no external model."],false);
  const binding=resolveModel(host.kernel.root,model).binding();
  binding.stream=async function*(request,route,signal){if(++syntheticCalls>60)throw Error("normal_browser_synthetic_budget");yield* reply(request).stream(request,route,signal);};
  binding.generate=async(request,route,signal)=>{if(++syntheticCalls>60)throw Error("normal_browser_synthetic_budget");return reply(request).generate(request,route,signal);};
  const invocations:{turnId:string;tool:string;requestKey:string;actionId:string|null;outcome:string;projectionExact:boolean}[]=[];
  const invoke=async(name:string,args:Record<string,unknown>)=>{
    activeCallId=`synthetic-${invocations.length+1}`;activeTool={name,input:args};
    const output=await withTimeout(50,()=>host.generate({caller,sessionId:session.id,message:"Run the fixed synthetic registered-tool step for this disposable normal-consent test."}));
    const calls=await host.withEnv(env=>env.uow.toolCalls.ofTurn(output.turn.id));const call=calls.find(value=>value.call.name===name);if(!call||calls.length!==1)throw Error("normal_browser_tool_journal_refused");
    const requestKey=defaultContentHash({turnId:output.turn.id,callId:call.callId});
    const actions=await host.withEnv(env=>env.uow.browserAutomation.list("action",session.id,100));const action=actions.find(value=>value.kind==="action"&&value.requestId===requestKey);
    let result:Record<string,unknown>|null=null;try{const parsed:unknown=JSON.parse(call.call.result?.output??"null");if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))result=parsed as Record<string,unknown>;}catch{ /* error projections remain opaque */ }
    const projectionExact=action?.kind==="action"&&action.state.phase==="terminal"&&call.call.result?.output===JSON.stringify(browserActionToolView(action));
    const outcome=typeof result?.outcome==="string"?result.outcome:call.call.result?.isError?"tool_error":"unknown";
    invocations.push({turnId:output.turn.id,tool:name,requestKey,actionId:action?.id??null,outcome,projectionExact:projectionExact===true});
    return {result,error:call.call.result?.isError===true,outcome};
  };
  const resultOf=(value:Awaited<ReturnType<typeof invoke>>,outcome:string)=>{if(value.error||!value.result||value.outcome!==outcome)throw Error("normal_browser_native_outcome_refused");return value.result;};
  const grants=()=>host.listBrowserGrants({caller,sessionId:session.id});
  const requireGrant=async(screenshots:boolean)=>{const view=await grants();const approved=view.items.filter(grant=>grant.state===BrowserConsentState.Approved);if(!view.available||approved.length!==1||approved[0]!.origins.length!==1||approved[0]!.origins[0]!==origin||approved[0]!.screenshots!==screenshots)throw Error("normal_person_consent_refused");return approved[0]!;};
  await publish("ready.json",{kind:"normal_browser_synthetic_adapter",modelDriven:false,paidModelCalls:0,sessionId:session.id,title:"Normal browser consent proof",origin,state:"select_chat_then_approve_origin_without_screenshots"});
  progress("waiting_person_consent_off");await sentinel("off-approved.once");const off=await requireGrant(false);
  progress("opening_without_screenshots");
  const opened=resultOf(await invoke("browser_open",{url}),"opened"),pageId=stringField(opened,"page_id"),epoch=numberField(opened,"page_epoch");
  const snapshot=resultOf(await invoke("browser_snapshot",{page_id:pageId,expected_page_epoch:epoch}),"snapshot"),documentId=stringField(snapshot,"document_id");
  const denied=await invoke("browser_screenshot",{page_id:pageId,expected_page_epoch:epoch,document_id:documentId});
  if(!denied.error&&denied.outcome!=="refused"|| (await host.listBrowserCaptures({caller,sessionId:session.id})).items.length!==0)throw Error("normal_screenshot_off_not_enforced");
  resultOf(await invoke("browser_close",{page_id:pageId,expected_page_epoch:epoch}),"closed");await host.browserAutomationRelay.waitForCleanup(AbortSignal.timeout(30000));
  await publish("off-complete.json",{screenshotsDenied:true,realOpenSnapshotClose:true,grantId:off.id,cleanup:host.browserAutomationRelay.cleanupStatus()});
  progress("waiting_person_consent_on");await sentinel("on-approved.once");const on=await requireGrant(true);const afterOff=await grants();if(!afterOff.items.some(grant=>grant.id===off.id&&grant.state===BrowserConsentState.Revoked))throw Error("normal_off_grant_not_revoked");
  progress("capturing_public_page");
  const second=resultOf(await invoke("browser_open",{url}),"opened"),page2=stringField(second,"page_id"),epoch2=numberField(second,"page_epoch");
  const snapshot2=resultOf(await invoke("browser_snapshot",{page_id:page2,expected_page_epoch:epoch2}),"snapshot"),document2=stringField(snapshot2,"document_id");
  const captured=resultOf(await invoke("browser_screenshot",{page_id:page2,expected_page_epoch:epoch2,document_id:document2}),"screenshot"),captureId=stringField(captured,"capture_id");
  const inspected=await invoke("browser_capture_get",{capture_id:captureId});if(inspected.error||inspected.result?.sha256!==captured.sha256)throw Error("normal_capture_manifest_not_inspected");
  const capture=await host.readBrowserCapture({caller,captureId});const hash=createHash("sha256").update(capture.data).digest("hex");
  if(hash!==capture.capture.sha256||capture.data.length!==capture.capture.bytes||Buffer.from(capture.data).subarray(0,8).toString("hex")!=="89504e470d0a1a0a")throw Error("normal_capture_bytes_refused");
  await writeFile(file("public-page.png"),capture.data,{flag:"wx"});
  await publish("capture-ready.json",{captureId,sha256:hash,bytes:capture.capture.bytes,width:capture.capture.width,height:capture.capture.height,grantId:on.id,modelDriven:false});
  progress("waiting_person_revoke");await sentinel("on-revoked.once");if(!(await grants()).items.some(grant=>grant.id===on.id&&grant.state===BrowserConsentState.Revoked))throw Error("normal_revoke_fact_missing");
  const beforeCount=await host.withEnv(async env=>(await env.uow.browserAutomation.list("action",session.id,100)).length);
  const refused=await invoke("browser_open",{url});const afterCount=await host.withEnv(async env=>(await env.uow.browserAutomation.list("action",session.id,100)).length);
  if(!refused.error&&refused.outcome!=="refused"||afterCount!==beforeCount)throw Error("normal_revoke_admission_not_fenced");
  const summary={kind:"ordinary_person_consent_native_browser",modelDriven:false,paidModelCalls:0,syntheticModelCalls:syntheticCalls,sessionId:session.id,origin,realPublicReadOnlySite:true,ownedFixtureGrantUsed:false,screenshotsOffEnforced:true,screenshotsOnCaptureVerified:true,revocationAdmissionFenced:true,invocations,capture:{id:captureId,sha256:hash,bytes:capture.capture.bytes,width:capture.capture.width,height:capture.capture.height}};
  await publish("done.json",summary);progress("waiting_parent_drain");
  await host.browserAutomationRelay.closeInputs();await host.browserAutomationRelay.waitForCleanup(AbortSignal.timeout(45000));
  const cleanup=host.browserAutomationRelay.cleanupStatus();if(Object.values(cleanup).some(value=>typeof value==="number"&&value!==0))throw Error("normal_browser_cleanup_not_drained");
  await publish("evidence.json",{...summary,state:"host_custody_drained_parent_stop_still_required",cleanup});progress("drained");
  await running.server.closed;
}catch(error){
  const fixtureCodes=new Set(["normal_browser_synthetic_budget","normal_browser_tool_journal_refused","normal_browser_native_outcome_refused","normal_browser_projection_refused","normal_capture_manifest_not_inspected","normal_capture_bytes_refused","normal_revoke_admission_not_fenced"]);const fixtureCode=error instanceof Error&&fixtureCodes.has(error.message)?error.message:null;
  let code:unknown;try{code=error&&typeof error==="object"?Object.getOwnPropertyDescriptor(error,"code")?.value:null;}catch{code=null}
  if(directory)await writeFile(join(directory,"failure.json"),JSON.stringify({kind:"normal_browser_canary_failed",step,fixtureCode,errorCode:typeof code==="string"&&new Set<string>(Object.values(AiErrorCode)).has(code)?code:null,modelDriven:false,paidModelCalls:0}),{flag:"wx"}).catch(()=>undefined);
  if(running){await running.host.browserAutomationRelay.closeInputs().catch(()=>undefined);}
  console.error("normal_browser_canary_refused");process.exitCode=1;
}finally{clearInterval(heartbeat);}
