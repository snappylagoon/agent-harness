import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { fromWire, toWire } from "@agent-harness/protocol";
import {
  BROWSER_CONTROLLER_CAPABILITY_HEADER, BROWSER_CONTROLLER_LIMITS, BROWSER_CONTROLLER_PRIVATE_ROOT,
  BrowserControllerPrivatePath, BrowserControllerBootstrapWireSchema, BrowserControllerReferenceWireSchema,
  BrowserControllerClaimWireSchema, BrowserControllerCaptureReferenceWireSchema,
  BrowserActionReceiptWireSchema, BrowserControllerRequestWireSchema, BrowserPageReleaseWireSchema,
} from "@agent-harness/protocol/BrowserAutomation";
import type { BrowserControllerBootstrap, BrowserControllerReference, BrowserActionReceipt, BrowserCaptureRelease, BrowserPageRelease, BrowserControllerOperation, BrowserControllerRelay } from "@agent-harness/protocol/BrowserAutomation";
export type { BrowserControllerOperation, BrowserControllerRelay } from "@agent-harness/protocol/BrowserAutomation";
import { jsonBody } from "../Rest";

const releaseSchema = BrowserControllerCaptureReferenceWireSchema.extend({ kind: z.enum(["released", "cleanup_unconfirmed"]) });
const captureSchema = BrowserControllerClaimWireSchema.extend({ artifact_id: BrowserControllerCaptureReferenceWireSchema.shape.artifact_id });
const unavailable = (): Response => new Response(null, { status: 403 });
const ControllerAdmission = { Active: "active", Closing: "closing" } as const;

/** Private native lifecycle injection. There is deliberately no ordinary-token install route. */
export function createBrowserControllerBridge(options: {
  readonly assertLive: (reference: BrowserControllerReference) => Promise<{ readonly active: boolean; readonly controllerInstanceId: string; readonly controllerEpoch: number }>;
  readonly assertCleanupLive?: (reference: BrowserControllerReference) => Promise<{ readonly active: boolean; readonly controllerInstanceId: string; readonly controllerEpoch: number }>;
  readonly relay: BrowserControllerRelay;
  readonly onControllerChanged?: (reference: BrowserControllerReference | null) => void;
  readonly onInputsClosed?: () => void | Promise<void>;
}) {
  let slot: { readonly bootstrap: BrowserControllerBootstrap; readonly controller: AbortController; readonly input: AbortController; admission: typeof ControllerAdmission[keyof typeof ControllerAdmission] } | null = null;
  function install(value: BrowserControllerBootstrap): void {
    const bootstrap = Object.freeze(fromWire(BrowserControllerBootstrapWireSchema, BrowserControllerBootstrapWireSchema.parse(toWire(BrowserControllerBootstrapWireSchema, value))) as BrowserControllerBootstrap);
    if (slot?.admission === ControllerAdmission.Closing) throw new Error("retiring browser controller cleanup must settle before replacement");
    if (slot?.bootstrap.controllerInstanceId === bootstrap.controllerInstanceId && bootstrap.controllerEpoch <= slot.bootstrap.controllerEpoch) throw new Error("browser controller epoch must advance");
    slot?.controller.abort();
    slot?.input.abort();
    slot = { bootstrap, controller: new AbortController(), input: new AbortController(), admission: ControllerAdmission.Active };
    options.onControllerChanged?.(Object.freeze({ controllerInstanceId: bootstrap.controllerInstanceId, controllerEpoch: bootstrap.controllerEpoch }));
  }
  function revoke(reference: BrowserControllerReference): void {
    if (slot?.bootstrap.controllerInstanceId === reference.controllerInstanceId && slot.bootstrap.controllerEpoch === reference.controllerEpoch) {
      slot.controller.abort(); slot.input.abort(); slot = null;
      options.onControllerChanged?.(null);
    }
  }
  async function assertion(reference: BrowserControllerReference, cleanup: boolean) {
    reference = Object.freeze({ controllerInstanceId: reference.controllerInstanceId, controllerEpoch: reference.controllerEpoch });
    const retained = slot;
    const matches = () => slot === retained && retained !== null && retained.bootstrap.controllerInstanceId === reference.controllerInstanceId && retained.bootstrap.controllerEpoch === reference.controllerEpoch;
    if (!matches() || !cleanup && retained?.admission !== ControllerAdmission.Active) return { active: false, ...reference };
    const check = cleanup ? options.assertCleanupLive ?? (retained?.admission === ControllerAdmission.Active ? options.assertLive : null) : options.assertLive;
    if (check === null) return { active: false, ...reference };
    const live = await check(reference);
    return { active: matches() && (cleanup || retained?.admission === ControllerAdmission.Active) && live.active && live.controllerInstanceId === reference.controllerInstanceId && live.controllerEpoch === reference.controllerEpoch, ...reference };
  }
  const assert = (reference: BrowserControllerReference) => assertion(reference, false);
  const assertCleanup = (reference: BrowserControllerReference) => assertion(reference, true);
  async function closeInputs(): Promise<void> {
    if (slot !== null) { slot.admission = ControllerAdmission.Closing; slot.input.abort(); }
    await options.onInputsClosed?.();
  }
  async function handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${BROWSER_CONTROLLER_PRIVATE_ROOT}/`)) return null;
    const retained = slot;
    const capability = request.headers.get(BROWSER_CONTROLLER_CAPABILITY_HEADER) ?? "";
    if (request.method !== "POST" || request.headers.has("origin") || retained === null || !/^[a-f0-9]{64}$/.test(capability) || !timingSafeEqual(Buffer.from(capability, "hex"), Buffer.from(retained.bootstrap.capability, "hex"))) return unavailable();
    const cleanup = url.pathname === BrowserControllerPrivatePath.Release || url.pathname === BrowserControllerPrivatePath.PageRelease;
    if (!cleanup && retained.admission !== ControllerAdmission.Active) return unavailable();
    const reference = Object.freeze({ controllerInstanceId: retained.bootstrap.controllerInstanceId, controllerEpoch: retained.bootstrap.controllerEpoch });
    const signal = AbortSignal.any([request.signal, retained.controller.signal, ...(!cleanup ? [retained.input.signal] : []), AbortSignal.timeout(BROWSER_CONTROLLER_LIMITS.actionDurationMs)]);
    const operation: BrowserControllerOperation = { signal, async assertCurrent() { signal.throwIfAborted(); if (slot !== retained || !(await assertion(reference, cleanup)).active) throw new Error("browser controller unavailable"); signal.throwIfAborted(); } };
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
      if (url.pathname === BrowserControllerPrivatePath.PageRelease) {
        const wire = BrowserPageReleaseWireSchema.parse(await jsonBody(request, 8192));
        if (wire.identity.controller_instance_id !== reference.controllerInstanceId || wire.identity.controller_epoch !== reference.controllerEpoch) return unavailable();
        await operation.assertCurrent();
        await options.relay.pageRelease(fromWire(BrowserPageReleaseWireSchema, wire) as BrowserPageRelease, operation);
      } else if (url.pathname === BrowserControllerPrivatePath.Receipt || url.pathname === BrowserControllerPrivatePath.Release) {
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
  return { install, revoke, assert, assertCleanup, closeInputs, handle };
}
