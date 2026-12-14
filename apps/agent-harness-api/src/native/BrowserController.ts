import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { fromWire, toWire } from "@agent-harness/protocol";
import {
  BROWSER_CONTROLLER_CAPABILITY_HEADER, BROWSER_CONTROLLER_LIMITS, BROWSER_CONTROLLER_PRIVATE_ROOT,
  BrowserControllerPrivatePath, BrowserControllerBootstrapWireSchema, BrowserControllerReferenceWireSchema,
  BrowserControllerClaimWireSchema, BrowserControllerCaptureReferenceWireSchema,
  BrowserActionReceiptWireSchema, BrowserControllerRequestWireSchema,
} from "@agent-harness/protocol/BrowserAutomation";
import type { BrowserControllerBootstrap, BrowserControllerReference, BrowserControllerRequest, BrowserActionReceipt, BrowserCaptureRelease } from "@agent-harness/protocol/BrowserAutomation";
import { jsonBody } from "../Rest";

export interface BrowserControllerOperation {
  readonly signal: AbortSignal;
  /** Recheck immediately before durable effects; never retain an assertion across external work. */
  assertCurrent(): Promise<void>;
}
export interface BrowserControllerRelay {
  claim(reference: BrowserControllerReference, actionId: string, operation: BrowserControllerOperation): Promise<BrowserControllerRequest | null>;
  receipt(receipt: BrowserActionReceipt, operation: BrowserControllerOperation): Promise<void>;
  capture(reference: BrowserControllerReference & { readonly actionId: string; readonly artifactId: string }, bytes: ReadableStream<Uint8Array>, operation: BrowserControllerOperation): Promise<void>;
  release(receipt: BrowserCaptureRelease, operation: BrowserControllerOperation): Promise<void>;
}
const releaseSchema = BrowserControllerCaptureReferenceWireSchema.extend({ kind: z.enum(["released", "cleanup_unconfirmed"]) });
const captureSchema = BrowserControllerClaimWireSchema.extend({ artifact_id: BrowserControllerCaptureReferenceWireSchema.shape.artifact_id });
const unavailable = (): Response => new Response(null, { status: 403 });

/** Private native lifecycle injection. There is deliberately no ordinary-token install route. */
export function createBrowserControllerBridge(options: {
  readonly assertLive: (reference: BrowserControllerReference) => Promise<{ readonly active: boolean; readonly controllerInstanceId: string; readonly controllerEpoch: number }>;
  readonly relay: BrowserControllerRelay;
}) {
  let slot: { readonly bootstrap: BrowserControllerBootstrap; readonly controller: AbortController } | null = null;
  function install(value: BrowserControllerBootstrap): void {
    const bootstrap = Object.freeze(fromWire(BrowserControllerBootstrapWireSchema, BrowserControllerBootstrapWireSchema.parse(toWire(BrowserControllerBootstrapWireSchema, value))) as BrowserControllerBootstrap);
    if (slot?.bootstrap.controllerInstanceId === bootstrap.controllerInstanceId && bootstrap.controllerEpoch <= slot.bootstrap.controllerEpoch) throw new Error("browser controller epoch must advance");
    slot?.controller.abort();
    slot = { bootstrap, controller: new AbortController() };
  }
  function revoke(reference: BrowserControllerReference): void {
    if (slot?.bootstrap.controllerInstanceId === reference.controllerInstanceId && slot.bootstrap.controllerEpoch === reference.controllerEpoch) {
      slot.controller.abort(); slot = null;
    }
  }
  async function assert(reference: BrowserControllerReference) {
    reference = Object.freeze({ controllerInstanceId: reference.controllerInstanceId, controllerEpoch: reference.controllerEpoch });
    const retained = slot;
    const matches = () => slot === retained && retained !== null && retained.bootstrap.controllerInstanceId === reference.controllerInstanceId && retained.bootstrap.controllerEpoch === reference.controllerEpoch;
    if (!matches()) return { active: false, ...reference };
    const live = await options.assertLive(Object.freeze({ ...reference }));
    return { active: matches() && live.active && live.controllerInstanceId === reference.controllerInstanceId && live.controllerEpoch === reference.controllerEpoch, ...reference };
  }
  async function handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${BROWSER_CONTROLLER_PRIVATE_ROOT}/`)) return null;
    const retained = slot;
    const capability = request.headers.get(BROWSER_CONTROLLER_CAPABILITY_HEADER) ?? "";
    if (request.method !== "POST" || request.headers.has("origin") || retained === null || !/^[a-f0-9]{64}$/.test(capability) || !timingSafeEqual(Buffer.from(capability, "hex"), Buffer.from(retained.bootstrap.capability, "hex"))) return unavailable();
    const reference = Object.freeze({ controllerInstanceId: retained.bootstrap.controllerInstanceId, controllerEpoch: retained.bootstrap.controllerEpoch });
    const signal = AbortSignal.any([request.signal, retained.controller.signal, AbortSignal.timeout(BROWSER_CONTROLLER_LIMITS.actionDurationMs)]);
    const operation: BrowserControllerOperation = { signal, async assertCurrent() { signal.throwIfAborted(); if (slot !== retained || !(await assert(reference)).active) throw new Error("browser controller unavailable"); signal.throwIfAborted(); } };
    try {
      await operation.assertCurrent();
      if (url.pathname === BrowserControllerPrivatePath.Claim) {
        const wire = BrowserControllerClaimWireSchema.parse(await jsonBody(request, 4096));
        if (wire.controller_instance_id !== reference.controllerInstanceId || wire.controller_epoch !== reference.controllerEpoch) return unavailable();
        const result = await options.relay.claim(reference, wire.action_id, operation);
        await operation.assertCurrent();
        if (result !== null && (result.actionId !== wire.action_id || result.identity.controllerInstanceId !== reference.controllerInstanceId || result.identity.controllerEpoch !== reference.controllerEpoch)) return unavailable();
        return result === null ? new Response(null, { status: 204 }) : Response.json(BrowserControllerRequestWireSchema.parse(toWire(BrowserControllerRequestWireSchema, result)));
      }
      if (url.pathname === BrowserControllerPrivatePath.Receipt || url.pathname === BrowserControllerPrivatePath.Release) {
        const schema = url.pathname === BrowserControllerPrivatePath.Receipt ? BrowserActionReceiptWireSchema : releaseSchema;
        const wire = schema.parse(await jsonBody(request, 128 * 1024));
        if (wire.identity.controller_instance_id !== reference.controllerInstanceId || wire.identity.controller_epoch !== reference.controllerEpoch) return unavailable();
        await operation.assertCurrent();
        if (url.pathname === BrowserControllerPrivatePath.Receipt) await options.relay.receipt(fromWire(BrowserActionReceiptWireSchema, wire) as BrowserActionReceipt, operation);
        else await options.relay.release(fromWire(releaseSchema, wire) as BrowserCaptureRelease, operation);
      } else if (url.pathname === BrowserControllerPrivatePath.Capture) {
        const wire = captureSchema.parse({ ...Object.fromEntries(url.searchParams), controller_epoch: Number(url.searchParams.get("controller_epoch")) });
        if (wire.controller_instance_id !== reference.controllerInstanceId || wire.controller_epoch !== reference.controllerEpoch || request.headers.get("content-type") !== "application/octet-stream" || request.body === null) return unavailable();
        let size = 0;
        const bounded = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { signal.throwIfAborted(); size += chunk.byteLength; if (size > BROWSER_CONTROLLER_LIMITS.captureBytes) throw new Error("capture exceeds ceiling"); controller.enqueue(chunk); } }), { signal });
        await options.relay.capture({ ...reference, actionId: wire.action_id, artifactId: wire.artifact_id }, bounded, operation);
      } else return new Response(null, { status: 404 });
      await operation.assertCurrent();
      return new Response(null, { status: 204 });
    } catch { return unavailable(); }
  }
  return { install, revoke, assert, handle };
}
