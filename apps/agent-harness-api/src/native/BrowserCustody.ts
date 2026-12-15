/** Fixed native assertion transport. Credentials travel only through private child stdin. */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, posix } from "node:path";
import { z } from "zod";
import { BrowserOwnerPlatform, BrowserOwnerTransport, browserOwnerPlatform } from "@agent-harness/protocol/BrowserDriverCodes";
import type { BrowserControllerBootstrap, BrowserControllerReference } from "@agent-harness/protocol/BrowserAutomation";

export const NATIVE_OWNER_REF_ENV = "AGENT_HARNESS_NATIVE_OWNER_REF";
export const BROWSER_BOOTSTRAP_ENV = "AGENT_HARNESS_BROWSER_CONTROLLER_BOOTSTRAP";
const ownerProgram = { program: z.string().min(1), program_digest: z.string().regex(/^[a-f0-9]{64}$/), owner: z.strictObject({ pid: z.number().int().positive().safe(), created_at: z.string().regex(/^[0-9]{1,24}$/) }) };
const SOCKET_SUFFIX = "-browser.sock";
const SOCKET_WAIT_SUFFIX = "-browser-wait.sock";
/** sun_path is 104 bytes on macOS (108 on Linux): the longest derived endpoint (the wait socket) must fit. */
const SOCKET_PATH_MAX_BYTES = 100;
const SOCKET_DERIVED_MAX_BYTES = 104;
/** An absolute POSIX path with no NUL byte and no `..` segment, short enough for a Unix socket, ending in the fixed suffix. */
const socketPath = z.string().refine(value => posix.isAbsolute(value) && !value.includes("\0") && !value.split("/").includes("..") && value.endsWith(SOCKET_SUFFIX)
  && Buffer.byteLength(value) <= SOCKET_PATH_MAX_BYTES && Buffer.byteLength(value) - SOCKET_SUFFIX.length + SOCKET_WAIT_SUFFIX.length <= SOCKET_DERIVED_MAX_BYTES);
const namedPipeOwner = z.strictObject({ transport: z.literal(BrowserOwnerTransport.NamedPipe), ...ownerProgram, pipe_name: z.string().regex(/^[A-Za-z0-9-]{1,120}-browser$/) });
const unixSocketOwner = z.strictObject({ transport: z.literal(BrowserOwnerTransport.UnixSocket), ...ownerProgram, socket_path: socketPath });
/** The owner JSON: a strict union on `transport`; an absent key means the named pipe, so Windows owners written before the key existed keep working. */
const ownerSchema = z.preprocess(value => typeof value === "object" && value !== null && !Array.isArray(value) && !("transport" in value) ? { transport: BrowserOwnerTransport.NamedPipe, ...value } : value, z.discriminatedUnion("transport", [namedPipeOwner, unixSocketOwner]));
const platformTransport: Record<BrowserOwnerPlatform, BrowserOwnerTransport> = { [BrowserOwnerPlatform.Windows]: BrowserOwnerTransport.NamedPipe, [BrowserOwnerPlatform.Macos]: BrowserOwnerTransport.UnixSocket, [BrowserOwnerPlatform.Linux]: BrowserOwnerTransport.UnixSocket };
export type NativeOwnerAssertion = ((bootstrap: BrowserControllerBootstrap,mode?:"input"|"cleanup") => Promise<boolean>) & {drain?:(signal:AbortSignal,operationId?:string)=>Promise<void>};
export type BrowserNativeAssertion = NativeOwnerAssertion;
export type NativeOwnerOptions = { platform?: string; spawnHelper?: typeof spawn };

export async function createBrowserNativeAssertion(encoded: string, options: NativeOwnerOptions = {}): Promise<NativeOwnerAssertion> {
  const owner = ownerSchema.parse(JSON.parse(encoded));
  const platform = browserOwnerPlatform(options.platform ?? process.platform);
  const spawnHelper = options.spawnHelper ?? spawn;
  if (platform === null || platformTransport[platform] !== owner.transport || !isAbsolute(owner.program)) throw new Error("browser_native_owner_unavailable");
  // The actual owner retains this image's file pin for its lifetime. Verify that same measured image.
  const info = await lstat(owner.program);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024) throw new Error("browser_native_owner_unavailable");
  const program = await readFile(owner.program, { signal: AbortSignal.timeout(5000) });
  if (createHash("sha256").update(program).digest("hex") !== owner.program_digest) throw new Error("browser_native_owner_unavailable");
  // Only the endpoint derivation differs per transport; the helper protocol is shared.
  const endpoints = owner.transport === BrowserOwnerTransport.NamedPipe
    ? { assert: owner.pipe_name, base: owner.pipe_name.slice(0, -8), wait: `${owner.pipe_name}-wait` }
    : { assert: owner.socket_path, base: `${owner.socket_path.slice(0, -SOCKET_SUFFIX.length)}.sock`, wait: `${owner.socket_path.slice(0, -SOCKET_SUFFIX.length)}${SOCKET_WAIT_SUFFIX}` };
  const request=async(pipe:string,frame:string,timeout:number,signal?:AbortSignal):Promise<string|null>=>{
    return await new Promise<string|null>((resolve) => {
      let output = ""; let invalid = false; let settled = false;
      const child = spawnHelper(owner.program, ["--owner-request", pipe, String(owner.owner.pid), owner.owner.created_at, String(timeout)], { env: {}, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      const cancel=()=>{invalid=true;child.kill();finish(null);};const timer=setTimeout(cancel,timeout+1000);
      const finish = (result: string|null) => { if (!settled) { settled = true; clearTimeout(timer);signal?.removeEventListener("abort",cancel);resolve(result); } };
      child.on("error", () => finish(null));
      child.stdout.on("data", (bytes: Buffer) => { output += bytes.toString("utf8"); if (output.length > 4096) { invalid = true; child.kill(); } });
      child.stdin.on("error", () => { invalid = true; });
      child.on("close", (code) => finish(!invalid&&code===0?output.trim():null));
      signal?.addEventListener("abort",cancel,{once:true});if(signal?.aborted){cancel();return;}
      child.stdin.end(frame);
    });
  };
  const assertion:NativeOwnerAssertion=async(input,mode="input")=>{
    const bootstrap={controllerInstanceId:input.controllerInstanceId,controllerEpoch:input.controllerEpoch,capability:input.capability};
    const frame=`${mode==="cleanup"?"ASSERT_CLEANUP":"ASSERT"} ${Buffer.from(bootstrap.controllerInstanceId).toString("hex")} ${bootstrap.controllerEpoch} ${bootstrap.capability}`;
    return await request(endpoints.assert,frame,3000)===`ACTIVE ${Buffer.from(bootstrap.controllerInstanceId).toString("hex")} ${bootstrap.controllerEpoch}`;
  };
  assertion.drain=async(signal,known)=>{
    const base=endpoints.base;let id=known;
    if(!id){
      const current=(await request(base,"OWNER1\t0\t0\t3000\tCURRENT",3000,signal))?.split(" ");
      if(!current||current.length!==5||current[0]!=="LEASE"||current[1]!==String(owner.owner.pid)||current[2]!==owner.owner.created_at||!current.slice(3).every(value=>/^[0-9]+$/.test(value)))throw new Error("browser_cleanup_unconfirmed");
      const reply=await request(base,`OWNER1\t${current[3]}\t${current[4]}\t30000\tBROWSER_DRAIN`,30000,signal);
      if(reply==="CLEAN")return;id=reply?.startsWith("DRAIN ")?reply.slice(6):undefined;
    }
    if(!id||!/^drain-[a-f0-9]{64}$/.test(id)||await request(endpoints.wait,`WAIT ${id}`,30000,signal)!==`CLOSED ${id}`)throw new Error("browser_cleanup_unconfirmed");
  };
  return assertion;
}

export function privateBrowserLifecycle(bridge: { install(value: BrowserControllerBootstrap): void; revoke(reference: BrowserControllerReference): void; assert(reference: BrowserControllerReference): Promise<{ active: boolean; controllerInstanceId: string; controllerEpoch: number }>;assertCleanup?:(reference:BrowserControllerReference)=>Promise<{active:boolean;controllerInstanceId:string;controllerEpoch:number}>;closeInputs?:()=>Promise<void> }, native: NativeOwnerAssertion) {
  let retained: BrowserControllerBootstrap | null = null;
  let revision = 0;
  let drainId:string|undefined;
  return {
    async install(input: BrowserControllerBootstrap, signal: AbortSignal) {
      const current = ++revision;
      const value = Object.freeze({ controllerInstanceId: input.controllerInstanceId, controllerEpoch: input.controllerEpoch, capability: input.capability });
      signal.throwIfAborted();
      if (!(await native(value))) throw new Error("browser_native_owner_unavailable");
      signal.throwIfAborted();
      if (current !== revision) throw new Error("browser_native_owner_unavailable");
      bridge.install(value); retained = value;drainId=undefined;
    },
    revoke(reference: BrowserControllerReference) {
      revision++;
      if (retained?.controllerInstanceId === reference.controllerInstanceId && retained.controllerEpoch === reference.controllerEpoch) retained = null;
      bridge.revoke(reference);
    },
    assert: (reference: BrowserControllerReference) => bridge.assert(reference),
    assertCleanup:async(reference:BrowserControllerReference)=>bridge.assertCleanup?bridge.assertCleanup(reference):{active:false,...reference},
    closeInputs:async(operationId?:string)=>{if(!bridge.closeInputs)throw new Error("browser_cleanup_unavailable");if(operationId)drainId=operationId;await bridge.closeInputs();},
    prepareStop:async()=>{if(!native.drain)throw new Error("browser_cleanup_unavailable");await native.drain(AbortSignal.timeout(30000),drainId);},
    async assertCleanupLive(reference:BrowserControllerReference){const value=retained;const active=value!==null&&value.controllerInstanceId===reference.controllerInstanceId&&value.controllerEpoch===reference.controllerEpoch&&await native(value,"cleanup")&&retained===value;return{active,...reference};},
    async assertLive(reference: BrowserControllerReference) {
      const value = retained;
      const active = value !== null && value.controllerInstanceId === reference.controllerInstanceId && value.controllerEpoch === reference.controllerEpoch && await native(value) && retained === value;
      return { active, controllerInstanceId: reference.controllerInstanceId, controllerEpoch: reference.controllerEpoch };
    },
  };
}
