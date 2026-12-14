/** Private native owner client. Production registration/activation remains separately gated. */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { z } from "zod";
import { runSwapProcess } from "../SelfEditSwap";
import { deploymentControlReplySchema, deploymentControlRequestSchema } from "@agent-harness/api";
import type { DeploymentControlReply, DeploymentControlRequest } from "@agent-harness/api";
import type { SupervisorProcessIdentity } from "./SupervisorContract";
import { managedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import { selfEditDeploymentId } from "@agent-harness/core";
import { win32 } from "node:path";

const processSchema = z.object({ pid: z.number().int().positive().safe(), createdAt: z.string().regex(/^[0-9]{1,24}$/) }).strict();
const leaseSchema = z.object({ sourceGeneration: z.number().int().positive().safe(), generation: z.number().int().positive().safe(), owner: processSchema }).strict();
export type ManagedOwnerLease = z.infer<typeof leaseSchema>;
export type ManagedRegisteredDirectories = { readonly sourceRoot:string;readonly deploymentRoot:string;readonly sourceDirectoryFileId:string;readonly deploymentDirectoryFileId:string;readonly deploymentId:string };
/** Shape decoding is not attestation: installed callers must use registeredDirectories over verified native IPC. */
export function parseManagedDirectories(frame:string):ManagedRegisteredDirectories{
  const reply=frame.split(" ");
  if(reply.length!==6||reply[0]!=="DIRECTORIES"||!reply.slice(3,5).every(value=>/^[a-f0-9]{48}$/.test(value))||reply[5]!==selfEditDeploymentId(reply[4]!))throw new Error("managed_owner_directories_unknown");
  const decode=(encoded:string)=>{if(!/^(?:[a-f0-9]{2}){1,32768}$/.test(encoded))throw new Error("managed_owner_directories_unknown");const text=Buffer.from(encoded,"hex").toString("utf8");if(Buffer.from(text).toString("hex")!==encoded||/[\0\r\n]/.test(text))throw new Error("managed_owner_directories_unknown");const path=text.replace(/^\\\\\?\\/,"");if(!win32.isAbsolute(path)||path.split(/[\\/]/).some(part=>part===".."||part==="."))throw new Error("managed_owner_directories_unknown");return path;};
  return{sourceRoot:decode(reply[1]!),deploymentRoot:decode(reply[2]!),sourceDirectoryFileId:reply[3]!,deploymentDirectoryFileId:reply[4]!,deploymentId:reply[5]!};
}
export type ManagedEngineBirth = { generation: number; process: SupervisorProcessIdentity };
export type ManagedEngineObservation = (ManagedEngineBirth & { kind: "stopped" }) | (ManagedEngineBirth & {kind:"running";activeProcesses:number}) | { kind: "unknown" };
export type ManagedControllerObservation=Exclude<ManagedEngineObservation,{kind:"running"}>|(Extract<ManagedEngineObservation,{kind:"running"}>&{queryMembers:0|1;queryProcess:SupervisorProcessIdentity});
export type ManagedOwnerLaunch = { launchId: string; program: string; args: readonly string[]; workingDirectory: string; connectionRef: string; credentialRef: string; previousWorker?: string; purpose?: "job" | "bootstrap" };
export type ManagedControllerLaunch = { launchId: string; program: string; args: readonly string[]; workingDirectory: string };
const hex = (value: string): string => Buffer.from(value, "utf8").toString("hex");
const key = (value: string): string => createHash("sha256").update(value).digest("hex");
const listening = z.object({ event: z.literal("listening"), port: z.number().int().min(1).max(65535), url: z.string().optional(), build_id: z.string().optional(), pid: z.number().optional() });
/** Tokens are resolved only into private stdin; never arguments, receipts, journal or errors. */
export class NativeManagedOwner {
  private lease: ManagedOwnerLease;
  private readonly options: {binary:string;pipeName:string;privateWorkingDirectory:string;credential:(reference:string)=>Promise<string>};
  constructor(options: { binary: string; pipeName: string; privateWorkingDirectory: string; lease: ManagedOwnerLease; credential: (reference: string) => Promise<string> }) {
    this.lease = leaseSchema.parse(options.lease);
    this.options={binary:options.binary,pipeName:options.pipeName,privateWorkingDirectory:options.privateWorkingDirectory,credential:options.credential};
    if (!/^[A-Za-z0-9-]{1,100}$/.test(options.pipeName)) throw new Error("managed_owner_reference_invalid");
  }
  get receipt(): ManagedOwnerLease { return structuredClone(this.lease); }
  assertLeaseSync(input:ManagedOwnerLease):void{
    const expected=leaseSchema.parse(input);if(expected.owner.pid!==this.lease.owner.pid||expected.owner.createdAt!==this.lease.owner.createdAt)throw new Error("managed_owner_lease_stale");
    const frame=`OWNER1\t${expected.sourceGeneration}\t${expected.generation}\t4000\tASSERT`;
    const result=spawnSync(this.options.binary,["--owner-request",this.options.pipeName,String(expected.owner.pid),expected.owner.createdAt,"4000"],{cwd:this.options.privateWorkingDirectory,env:{},input:frame,timeout:5000,windowsHide:true,encoding:"utf8",maxBuffer:4096});
    if(result.status!==0||result.error||result.stdout.trim()!==`LEASE ${expected.owner.pid} ${expected.owner.createdAt} ${expected.sourceGeneration} ${expected.generation}`)throw new Error("managed_owner_lease_stale");
  }
  private async credential(reference:string,signal:AbortSignal):Promise<string>{
    const scoped=AbortSignal.any([signal,AbortSignal.timeout(10000)]);let aborted!:()=>void;
    try{
      scoped.throwIfAborted();
      const token=await Promise.race([this.options.credential(reference),new Promise<never>((_,reject)=>{aborted=()=>reject(new Error("managed_owner_credential_unconfirmed"));scoped.addEventListener("abort",aborted,{once:true});})]);
      if(typeof token!=="string"||!token||token.length>4096||token.includes("\0"))throw new Error();return token;
    }catch{throw new Error("managed_owner_credential_unconfirmed");}finally{scoped.removeEventListener("abort",aborted);}
  }
  async currentLease(signal: AbortSignal): Promise<ManagedOwnerLease> {
    const reply=(await this.request(["CURRENT"],signal)).split(" ");
    if(reply.length!==5||reply[0]!=="LEASE"||Number(reply[1])!==this.lease.owner.pid||reply[2]!==this.lease.owner.createdAt)throw new Error("managed_owner_lease_unknown");
    const lease=leaseSchema.parse({owner:this.lease.owner,sourceGeneration:Number(reply[3]),generation:Number(reply[4])});
    if(lease.sourceGeneration<this.lease.sourceGeneration||lease.generation<this.lease.generation)throw new Error("managed_owner_lease_regressed");
    this.lease=lease;return this.receipt;
  }
  async startController(spec: ManagedControllerLaunch, preparedRegistration: string, signal: AbortSignal): Promise<ManagedEngineBirth> { return this.controllerStart("CONTROLLER_START",spec,preparedRegistration,signal); }
  async replaceController(spec: ManagedControllerLaunch, preparedRegistration: string, signal: AbortSignal): Promise<ManagedEngineBirth> { return this.controllerStart("CONTROLLER_REPLACE",spec,preparedRegistration,signal); }
  private async controllerStart(command:string,spec:ManagedControllerLaunch,preparedRegistration:string,signal:AbortSignal):Promise<ManagedEngineBirth>{
    const launch={...spec,args:[...spec.args]};const scoped=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
    const reply = (await this.request([command, key(launch.launchId), hex(launch.program), hex(launch.workingDirectory), String(launch.args.length), ...launch.args.map(hex), hex(preparedRegistration)], scoped)).split(" ");
    if (reply.length !== 4 || reply[0] !== "CONTROLLER") throw new Error("managed_controller_start_unconfirmed");
    const ready=await this.waitController(launch.launchId,"READY",scoped);if(JSON.stringify(ready)!==JSON.stringify(this.birth(reply)))throw new Error("managed_controller_start_unconfirmed");return ready;
  }
  private async waitController(launchId:string,phase:"READY"|"BOOTSTRAPPED",signal:AbortSignal):Promise<ManagedEngineBirth>{
    const lease=this.receipt;const result=await runSwapProcess({program:this.options.binary,args:["--owner-request",`${this.options.pipeName}-controller`,String(lease.owner.pid),lease.owner.createdAt,"30000"],workingDirectory:this.options.privateWorkingDirectory,env:{},input:`WAIT ${key(launchId)} ${phase}`,signal,timeoutMs:31000});
    const reply=result.stdout.trim().split(" ");if(result.exitCode!==0||reply.length!==4||reply[0]!=="CONTROLLER")throw new Error("managed_controller_handshake_unconfirmed");return this.birth(reply);
  }
  async bootstrapController(launchId: string, bootstrappedRegistration: string, signal: AbortSignal): Promise<ManagedEngineBirth> {
    const reply = (await this.request(["CONTROLLER_BOOTSTRAP", key(launchId), hex(bootstrappedRegistration)], signal)).split(" ");
    if (reply.length !== 4 || reply[0] !== "CONTROLLER") throw new Error("managed_controller_bootstrap_unconfirmed");
    const ready=await this.waitController(launchId,"BOOTSTRAPPED",signal);if(JSON.stringify(ready)!==JSON.stringify(this.birth(reply)))throw new Error("managed_controller_bootstrap_unconfirmed");return ready;
  }
  async observeController(launchId: string, signal: AbortSignal): Promise<ManagedControllerObservation> {
    const frame=await this.request(["CONTROLLER_ACCOUNTING",key(launchId)],signal);const parts=frame.split(" ");if(parts[0]!=="RUNNING")return this.observation(frame)as Exclude<ManagedEngineObservation,{kind:"running"}>;
    if(parts.length!==8)throw new Error("managed_controller_observation_unknown");const observed=this.observation(parts.slice(0,5).join(" "));if(observed.kind!=="running")throw new Error("managed_controller_observation_unknown");
    return{...observed,queryMembers:z.union([z.literal(0),z.literal(1)]).parse(Number(parts[5])),queryProcess:processSchema.parse({pid:Number(parts[6]),createdAt:parts[7]})};
  }
  async offerDesktop(launchId: string, input: ManagedDesktopOffer, signal: AbortSignal): Promise<void> {
    const offer = managedDesktopOffer(input); const context = offer.context;
    if (offer.owner.pid !== this.lease.owner.pid || offer.owner.createdAt !== this.lease.owner.createdAt || offer.sourceGeneration !== this.lease.sourceGeneration || offer.leaseGeneration !== this.lease.generation) throw new Error("managed_desktop_owner_stale");
    const fields = context.kind === "bootstrap" ? ["", "", "", "", "", ""] : [hex(context.jobId), String(context.attempt), hex(context.supervisorReceiptId), hex(context.sessionId), String(context.cursor), hex(`${context.turnIds.join(",")}|${context.approvalIds.join(",")}`)];
    if (await this.request(["OFFER", key(launchId), context.kind, offer.artifactDigest, hex(offer.buildId), ...fields], signal) !== "OFFERED") throw new Error("managed_desktop_offer_unknown");
    if (JSON.stringify(await this.desktopOffer(signal)) !== JSON.stringify(offer)) throw new Error("managed_desktop_offer_stale");
  }
  async desktopOffer(signal: AbortSignal): Promise<ManagedDesktopOffer> {
    const reply = await this.request(["CLIENT_OFFER"], signal);
    if (!reply.startsWith("OFFER ")) throw new Error("managed_desktop_offer_unknown");
    try { return managedDesktopOffer(JSON.parse(Buffer.from(reply.slice(6), "hex").toString("utf8"))); } catch { throw new Error("managed_desktop_offer_unknown"); }
  }
  private desktopCommand(command: string, input: ManagedDesktopOffer): string[] {
    const offer = managedDesktopOffer(input);
    return [command, hex(offer.connectionRef), String(offer.generation), String(offer.process.pid), offer.process.createdAt];
  }
  async resolveDesktop(input: ManagedDesktopOffer, signal: AbortSignal): Promise<{ baseUrl: string; token: string }> {
    const reply = (await this.request(this.desktopCommand("CLIENT_CONNECTION", input), signal)).split(" ");
    if (reply.length !== 3 || reply[0] !== "CONNECTION") throw new Error("managed_desktop_connection_unknown");
    try {
      const meta = listening.parse(JSON.parse(Buffer.from(reply[1]!, "hex").toString("utf8")));
      const token = Buffer.from(reply[2]!, "hex").toString("utf8");
      if (!token || token.length > 4096) throw new Error();
      return { baseUrl: `http://127.0.0.1:${meta.port}`, token };
    } catch { throw new Error("managed_desktop_connection_unknown"); }
  }
  async observeDesktop(input:ManagedDesktopOffer,signal:AbortSignal):Promise<{phase:"probation"|"open";acceptedUserWrites:boolean;releaseConfirmed:boolean}>{
    const expected=managedDesktopOffer(input);const reply=(await this.request(this.desktopCommand("CLIENT_OBSERVE",expected),signal)).split(" ");
    if(reply.length!==3||reply[0]!=="OBSERVATION"||(reply[1]!=="0"&&reply[1]!=="1"))throw new Error("managed_desktop_observation_unconfirmed");
    try{
      const observed=deploymentControlReplySchema.parse(JSON.parse(Buffer.from(reply[2]!,"hex").toString("utf8")));
      if(!observed.ok||observed.kind!=="observe"||observed.receipt_id!==expected.connectionRef||observed.generation!==expected.generation||(observed.data.phase!=="probation"&&observed.data.phase!=="open"))throw new Error();
      return{phase:observed.data.phase,acceptedUserWrites:observed.data.accepted_user_writes,releaseConfirmed:reply[1]==="1"};
    }catch{throw new Error("managed_desktop_observation_unconfirmed");}
  }
  async acknowledgeDesktop(input: ManagedDesktopOffer, signal: AbortSignal): Promise<ManagedDesktopOffer> { return this.desktopAck("CLIENT_ACK", input, signal); }
  async assertDesktopAck(input: ManagedDesktopOffer, signal: AbortSignal): Promise<ManagedDesktopOffer> { return this.desktopAck("CLIENT_ACK_QUERY", input, signal); }
  async waitDesktopAck(input:ManagedDesktopOffer,signal:AbortSignal):Promise<ManagedDesktopOffer>{
    const expected=managedDesktopOffer(input);const lease=this.receipt;const scoped=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
    if(expected.owner.pid!==lease.owner.pid||expected.owner.createdAt!==lease.owner.createdAt||expected.sourceGeneration!==lease.sourceGeneration||expected.leaseGeneration!==lease.generation)throw new Error("managed_desktop_ack_scope_invalid");
    const frame=`WAIT ${expected.sourceGeneration} ${expected.leaseGeneration} ${hex(expected.connectionRef)} ${expected.generation} ${expected.process.pid} ${expected.process.createdAt}`;
    const result=await runSwapProcess({program:this.options.binary,args:["--owner-request",`${this.options.pipeName}-desktop-ack`,String(lease.owner.pid),lease.owner.createdAt,"30000"],workingDirectory:this.options.privateWorkingDirectory,env:{},input:frame,signal:scoped,timeoutMs:31000});
    if(result.exitCode!==0||!result.stdout.trim().startsWith("ACK "))throw new Error("managed_desktop_ack_unconfirmed");
    let actual:ManagedDesktopOffer;try{actual=managedDesktopOffer(JSON.parse(Buffer.from(result.stdout.trim().slice(4),"hex").toString("utf8")));}catch{throw new Error("managed_desktop_ack_unconfirmed");}
    if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error("managed_desktop_ack_stale");
    return this.assertDesktopAck(expected,scoped);
  }
  private async desktopAck(command: string, input: ManagedDesktopOffer, signal: AbortSignal): Promise<ManagedDesktopOffer> {
    const expected = managedDesktopOffer(input);
    const reply = await this.request(this.desktopCommand(command, expected), signal);
    if (!reply.startsWith("ACK ")) throw new Error("managed_desktop_ack_unconfirmed");
    try {
      const actual = managedDesktopOffer(JSON.parse(Buffer.from(reply.slice(4), "hex").toString("utf8")));
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error();
      return actual;
    } catch { throw new Error("managed_desktop_ack_unconfirmed"); }
  }
  async roots(signal: AbortSignal): Promise<{ sourceRoot: string; deploymentRoot: string; sourceFileId: string; deploymentFileId: string }> {
    const reply = (await this.request(["ROOTS"], signal)).split(" ");
    if (reply.length !== 5 || reply[0] !== "ROOTS" || !reply.slice(3).every((part) => /^[a-f0-9]{48}$/.test(part))) throw new Error("managed_owner_roots_unknown");
    const decode = (part: string) => Buffer.from(part, "hex").toString("utf8").replace(/^\\\\\?\\/, "");
    return { sourceRoot: decode(reply[1]!), deploymentRoot: decode(reply[2]!), sourceFileId: reply[3]!, deploymentFileId: reply[4]! };
  }
  /** Actual held directory identities, separate from ROOTS generation-file fences. This observation alone installs no job authority. */
  async registeredDirectories(signal:AbortSignal):Promise<ManagedRegisteredDirectories>{
    return parseManagedDirectories(await this.request(["DIRECTORIES"],signal));
  }
  private async request(command: readonly string[], signal: AbortSignal, timeoutMs = 10000, scope:ManagedOwnerLease=this.lease): Promise<string> {
    const lease = leaseSchema.parse(scope);
    const frame = ["OWNER1", String(lease.sourceGeneration), String(lease.generation), String(timeoutMs), ...command].join("\t");
    if (frame.length > 30000 || frame.includes("\n") || frame.includes("\r")) throw new Error("managed_owner_frame_refused");
    const result = await runSwapProcess({ program: this.options.binary, args: ["--owner-request", this.options.pipeName, String(lease.owner.pid), lease.owner.createdAt, String(timeoutMs)], workingDirectory: this.options.privateWorkingDirectory, env: {}, input: frame, signal, timeoutMs: timeoutMs + 1000 });
    if (result.exitCode !== 0 || result.stdout.trim() === "REFUSED") throw new Error("managed_owner_request_refused");
    return result.stdout.trim();
  }
  async assert(signal: AbortSignal): Promise<void> {
    const expected = `LEASE ${this.lease.owner.pid} ${this.lease.owner.createdAt} ${this.lease.sourceGeneration} ${this.lease.generation}`;
    if (await this.request(["ASSERT"], signal) !== expected) throw new Error("managed_owner_lease_stale");
  }
  async beginJob(jobId: string, attempt: number, deploymentId: string, signal: AbortSignal): Promise<ManagedOwnerLease> {
    return this.jobGeneration("BEGIN", jobId, attempt, deploymentId, signal);
  }
  /** Reconcile a lost BEGIN reply by reading its sealed result; never increments either counter. */
  async queryJob(jobId: string, attempt: number, deploymentId: string, signal: AbortSignal): Promise<ManagedOwnerLease> {
    return this.jobGeneration("BEGIN_RESULT", jobId, attempt, deploymentId, signal);
  }
  private async jobGeneration(command: "BEGIN" | "BEGIN_RESULT", jobId: string, attempt: number, deploymentId: string, signal: AbortSignal): Promise<ManagedOwnerLease> {
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("managed_owner_job_invalid");
    const reply = (await this.request([command, key(jobId), String(attempt), key(deploymentId)], signal)).split(" ");
    if (reply.length !== 5 || reply[0] !== "LEASE" || Number(reply[1]) !== this.lease.owner.pid || reply[2] !== this.lease.owner.createdAt) throw new Error("managed_owner_begin_unknown");
    this.lease = leaseSchema.parse({ owner: this.lease.owner, sourceGeneration: Number(reply[3]), generation: Number(reply[4]) });
    return this.receipt;
  }
  async pin(path: string, signal: AbortSignal): Promise<void> { if (await this.request(["PIN", hex(path)], signal) !== "PINNED") throw new Error("managed_owner_pin_unknown"); }
  async launch(spec: ManagedOwnerLaunch, signal: AbortSignal): Promise<ManagedEngineBirth & { port: number }> {
    const launch={launchId:spec.launchId,program:spec.program,args:[...spec.args],workingDirectory:spec.workingDirectory,connectionRef:spec.connectionRef,credentialRef:spec.credentialRef,previousWorker:spec.previousWorker,purpose:spec.purpose};
    const scope=this.receipt;
    const token = await this.credential(launch.credentialRef,signal);
    if(signal.aborted)throw new Error("managed_owner_request_refused");
    return this.started(await this.request([launch.purpose === "bootstrap" ? "LAUNCH_BOOTSTRAP" : "LAUNCH", key(launch.launchId), hex(launch.program), hex(launch.workingDirectory), hex(launch.connectionRef), hex(token), hex(launch.previousWorker ?? ""), String(launch.args.length), ...launch.args.map(hex)], signal,10000,scope));
  }
  async queryLaunch(launchId: string, signal: AbortSignal): Promise<ManagedEngineBirth & { port: number }> {
    return this.started(await this.request(["LISTEN", key(launchId)], signal));
  }
  private started(frame: string): ManagedEngineBirth & { port: number } {
    const reply = frame.split(" ");
    if (reply.length !== 5 || reply[0] !== "STARTED") throw new Error("managed_owner_launch_unknown");
    try { const metadata = listening.parse(JSON.parse(Buffer.from(reply[4]!, "hex").toString("utf8"))); return { ...this.birth(reply), port: metadata.port }; }
    catch { throw new Error("managed_owner_launch_unknown"); }
  }
  private birth(reply: string[]): ManagedEngineBirth {
    const generation = z.number().int().positive().safe().parse(Number(reply[1]));
    return { generation, process: processSchema.parse({ pid: Number(reply[2]), createdAt: reply[3] }) };
  }
  async observe(launchId: string, signal: AbortSignal): Promise<ManagedEngineObservation> {
    return this.observation(await this.request(["OBSERVE", key(launchId)], signal));
  }
  private observation(frame: string): ManagedEngineObservation {
    const reply = frame.split(" ");
    if (reply[0] === "UNKNOWN") return { kind: "unknown" };
    if ((reply[0] !== "RUNNING" || reply.length !== 5) && (reply[0] !== "STOPPED" || reply.length !== 4)) throw new Error("managed_owner_observation_unknown");
    return reply[0]==="RUNNING"?{kind:"running",...this.birth(reply),activeProcesses:z.number().int().positive().safe().parse(Number(reply[4]))}:{kind:"stopped",...this.birth(reply)};
  }
  private async waitCleanup(frame:string,signal:AbortSignal):Promise<void>{
    const id=frame.startsWith("DRAIN ")?frame.slice(6):"";if(!/^drain-[a-f0-9]{64}$/.test(id))throw new Error("managed_browser_cleanup_unconfirmed");const scope=this.receipt;
    const result=await runSwapProcess({program:this.options.binary,args:["--owner-request",`${this.options.pipeName}-browser-wait`,String(scope.owner.pid),scope.owner.createdAt,"30000"],workingDirectory:this.options.privateWorkingDirectory,env:{},input:`WAIT ${id}`,signal,timeoutMs:31000});
    if(result.exitCode!==0||result.stdout.trim()!==`CLOSED ${id}`)throw new Error("managed_browser_cleanup_unconfirmed");
  }
  async drainBrowser(signal:AbortSignal):Promise<void>{const reply=await this.request(["BROWSER_DRAIN"],signal,30000);if(reply!=="CLEAN")await this.waitCleanup(reply,signal);}
  async driverEndpoint(launchId:string,expected:ManagedEngineBirth,signal:AbortSignal):Promise<{baseUrl:string;token:string}>{
    const birth={generation:z.number().int().positive().safe().parse(expected.generation),process:processSchema.parse(expected.process)};
    const reply=(await this.request(["DRIVER_ENDPOINT",key(launchId),String(birth.generation),String(birth.process.pid),birth.process.createdAt],signal)).split(" ");
    try{if(reply.length!==3||reply[0]!=="CONNECTION")throw new Error();const metadata=listening.parse(JSON.parse(Buffer.from(reply[1]!,"hex").toString("utf8")));const token=Buffer.from(reply[2]!,"hex").toString("utf8");if(!token||token.length>4096)throw new Error();return{baseUrl:`http://127.0.0.1:${metadata.port}`,token};}catch{throw new Error("managed_driver_endpoint_unconfirmed");}
  }
  async stop(launchId: string, expected: SupervisorProcessIdentity, signal: AbortSignal): Promise<void> {
    const birth = processSchema.parse(expected);
    const command=["STOP",key(launchId),String(birth.pid),birth.createdAt];const scope=this.receipt;let frame=await this.request(command,signal,10000,scope);if(frame.startsWith("DRAIN ")){await this.waitCleanup(frame,signal);frame=await this.request(command,signal,10000,scope);}const reply=frame.split(" ");
    if (reply.length !== 4 || reply[0] !== "STOPPED" || reply[2] !== String(birth.pid) || reply[3] !== birth.createdAt) throw new Error("managed_owner_stop_unknown");
  }
  async control(launchId: string, input: DeploymentControlRequest, signal: AbortSignal): Promise<DeploymentControlReply> {
    const request = deploymentControlRequestSchema.parse(input);
    const reply = await this.request(["CONTROL", key(launchId), request.request_id, hex(JSON.stringify(request))], signal, Math.min(30000, Math.max(1, request.deadline - Date.now())));
    if (!reply.startsWith("CONTROL ")) throw new Error("managed_owner_control_unknown");
    try {
      const result = deploymentControlReplySchema.parse(JSON.parse(Buffer.from(reply.slice(8), "hex").toString("utf8")));
      if (result.request_id !== request.request_id || result.receipt_id !== request.receipt_id || result.generation !== request.generation || (result.ok && result.kind !== request.kind)) throw new Error();
      if(result.ok&&request.kind==="freeze")await this.drainBrowser(signal);
      return result;
    } catch { throw new Error("managed_owner_control_unknown"); }
  }
  async shutdown(signal: AbortSignal): Promise<void> {let frame=await this.request(["SHUTDOWN"],signal);if(frame.startsWith("DRAIN ")){await this.waitCleanup(frame,signal);frame=await this.request(["SHUTDOWN"],signal);}if(frame!=="CLOSED")throw new Error("managed_owner_shutdown_unknown");}
}
