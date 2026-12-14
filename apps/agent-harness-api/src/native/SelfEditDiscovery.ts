/** Fixed metadata-only native controller transport. It grants no job or session effects. */
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { selfEditDeploymentId, selfEditDiscoveryHintOf, selfEditDiscoveryHintSchema, selfEditDiscoveryPageSchema, selfEditDiscoveryEventSchema } from "@agent-harness/core";
import type { SelfEditDiscoveryPage, SelfEditDiscoveryEvent } from "@agent-harness/core";
import { EventType, isBusGap } from "@agent-harness/event-bus";
import type { BusGap } from "@agent-harness/event-bus";
import type { IHost } from "@agent-harness/host";
import { jsonBody } from "../Rest";

export const SelfEditDiscoveryPrivatePath = { Scan: "/_deployment/self_edit/scan", Events: "/_deployment/self_edit/events" } as const;
export const SELF_EDIT_DISCOVERY_CAPABILITY_HEADER = "x-harness-self-edit-capability";
export const SelfEditDiscoveryPrivateKind = { Install: "self_edit_discovery_install", Revoke: "self_edit_discovery_revoke", Scan: "self_edit_scan" } as const;
const id = z.string().min(1).max(128).regex(/^[^\x00-\x20\x7f]+$/), positive = z.number().int().positive().safe();
const processIdentity = z.strictObject({ pid: positive, createdAt: z.string().regex(/^[0-9]{1,24}$/) });
/** Values are supplied only by the retained native execution registration, never HTTP request selectors. */
export const selfEditDiscoveryRegistrationSchema = z.strictObject({
  scopeId: z.string().regex(/^[a-f0-9]{64}$/), capability: z.string().regex(/^[a-f0-9]{64}$/), tenant: id,
  deploymentId: id, deploymentDirectoryFileId: z.string().regex(/^[a-f0-9]{48}$/), dataDirectoryFileId: z.string().regex(/^[a-f0-9]{48}$/),
  sourceGeneration: positive, generation: positive, engineGeneration: positive, engine: processIdentity,
  controllerGeneration: positive, controller: processIdentity, configurationDigest: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(value => value.deploymentId === selfEditDeploymentId(value.deploymentDirectoryFileId));
export type SelfEditDiscoveryRegistration = z.infer<typeof selfEditDiscoveryRegistrationSchema>;
const scanWire = z.strictObject({ after_job_id: id.nullable(), limit: positive.max(100) });
const eventsWire = z.strictObject({ after: z.number().int().nonnegative().safe() });
type Slot = { readonly registration: Readonly<SelfEditDiscoveryRegistration>; readonly lifetime: AbortController };
const refused = () => new Response(null, { status: 403 });
const hintWire = (job: ReturnType<typeof selfEditDiscoveryHintOf>) => ({ job_id: job.jobId, session_id: job.sessionId, attempt: job.attempt, revision: job.revision, phase: job.phase });
const pageWire = (page: SelfEditDiscoveryPage) => ({ jobs: page.jobs.map(hintWire), next_job_id: page.nextJobId, complete: page.complete, cursor: page.cursor });
const eventWire = (event: SelfEditDiscoveryEvent | BusGap) => isBusGap(event) ? event : { cursor: event.cursor, job: hintWire(event.job) };

export function createSelfEditDiscoveryBridge(options: {
  readonly host: IHost;
  readonly available: () => boolean;
  readonly assertNative: (registration: Readonly<SelfEditDiscoveryRegistration>, signal: AbortSignal) => Promise<boolean>;
}) {
  let slot: Slot | null = null;
  let revision = 0;
  const current = async (expected: Slot, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (slot !== expected || !options.available() || expected.lifetime.signal.aborted || !await options.assertNative(expected.registration, signal)) throw Error("self_edit_discovery_unavailable");
    signal.throwIfAborted();
    if (slot !== expected || !options.available() || expected.lifetime.signal.aborted) throw Error("self_edit_discovery_unavailable");
  };
  const revoke = () => { revision++; const prior = slot; slot = null; prior?.lifetime.abort(); };
  const install = async (input: SelfEditDiscoveryRegistration, signal: AbortSignal) => {
    const version = ++revision;
    const registration = Object.freeze(selfEditDiscoveryRegistrationSchema.parse(structuredClone(input)));
    if (registration.tenant !== options.host.tenant || !await options.assertNative(registration, signal)) throw Error("self_edit_discovery_registration_refused");
    signal.throwIfAborted();
    if (version !== revision) throw Error("self_edit_discovery_registration_refused");
    const prior = slot;
    slot = { registration, lifetime: new AbortController() };
    prior?.lifetime.abort();
  };
  const scan = async (expected: Slot, afterJobId: string | null, limit: number, signal: AbortSignal): Promise<SelfEditDiscoveryPage> => {
    await current(expected, signal);
    const bus = await options.host.bus(), cursor = await bus.head();
    const raw = await options.host.withEnv(env => env.uow.selfEditJobs.page(options.host.tenant, afterJobId, limit));
    const complete = raw.length < limit;
    const page = selfEditDiscoveryPageSchema.parse({ jobs: raw.filter(job => job.tenant === options.host.tenant && job.target.deploymentId === expected.registration.deploymentId).map(selfEditDiscoveryHintOf), nextJobId: complete ? null : raw.at(-1)!.jobId, complete, cursor });
    await current(expected, signal);
    return page;
  };
  async function* events(expected: Slot, after: number, signal: AbortSignal): AsyncGenerator<SelfEditDiscoveryEvent | BusGap> {
    await current(expected, signal);
    const bus = await options.host.bus();
    for await (const event of bus.subscribe([EventType.SelfEditJobChanged], { after, signal })) {
      await current(expected, signal);
      if (isBusGap(event)) { yield event; continue; }
      const jobId = event.data["job_id"];
      if (typeof jobId !== "string" || event.subject !== jobId) continue;
      const canonical = await options.host.withEnv(env => env.uow.selfEditJobs.get(options.host.tenant, jobId));
      if (!canonical || canonical.tenant !== options.host.tenant || canonical.target.deploymentId !== expected.registration.deploymentId) continue;
      const hint = selfEditDiscoveryHintSchema.safeParse({ jobId, sessionId: event.data["session_id"], attempt: event.data["attempt"], revision: event.data["revision"], phase: event.data["phase"] });
      if (!hint.success || hint.data.sessionId !== canonical.sessionId || hint.data.attempt > canonical.attempt || hint.data.revision > canonical.revision) continue;
      await current(expected, signal);
      yield selfEditDiscoveryEventSchema.parse({ cursor: event.seq, job: hint.data });
    }
  }
  async function handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (url.pathname !== SelfEditDiscoveryPrivatePath.Scan && url.pathname !== SelfEditDiscoveryPrivatePath.Events) return null;
    const expected = slot, capability = request.headers.get(SELF_EDIT_DISCOVERY_CAPABILITY_HEADER);
    if (!expected || request.method !== "POST" || url.search || request.headers.has("origin") || !capability || !/^[a-f0-9]{64}$/.test(capability) || !timingSafeEqual(Buffer.from(capability), Buffer.from(expected.registration.capability))) return refused();
    const operation = new AbortController(), signal = AbortSignal.any([operation.signal, request.signal, expected.lifetime.signal]);
    try {
      if (url.pathname === SelfEditDiscoveryPrivatePath.Scan) {
        const input = scanWire.parse(await jsonBody(request, 4096));
        const page = await scan(expected, input.after_job_id, input.limit, signal);
        const body = JSON.stringify(pageWire(page));
        if (Buffer.byteLength(body) > 128 * 1024) return refused();
        await current(expected, signal);
        return new Response(body, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
      }
      const input = eventsWire.parse(await jsonBody(request, 4096));
      await current(expected, signal);
      const iterator = events(expected, input.after, signal);
      let cleanup: (() => void) | undefined;
      let phase: "open" | "closed" = "open";
      const finish = (controller: ReadableStreamDefaultController<Uint8Array>) => { if (phase === "closed") return; phase = "closed"; cleanup?.(); controller.close(); };
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const abort = () => { finish(controller); void iterator.return(undefined).catch(() => undefined); };
          signal.addEventListener("abort", abort, { once: true });
          cleanup = () => signal.removeEventListener("abort", abort);
        },
        async pull(controller) {
          try {
            const next = await iterator.next();
            if (next.done) { finish(controller); return; }
            const bytes = new TextEncoder().encode(`${JSON.stringify(eventWire(next.value))}\n`);
            if (bytes.byteLength > 4096) throw Error("self_edit_discovery_frame_refused");
            await current(expected, signal);
            controller.enqueue(bytes);
          } catch { finish(controller); operation.abort(); }
        },
        async cancel() { phase = "closed"; cleanup?.(); operation.abort(); await iterator.return(undefined); },
      }, { highWaterMark: 0 });
      return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
    } catch { operation.abort(); return refused(); }
  }
  /** Secret-free view of the installed registration for currentness checks (same digests as scripts/selfedit/DriverCapability.ts). */
  const installed = () => {
    if (!slot) return null;
    const { capability, ...rest } = slot.registration;
    const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sort(v)])) : value;
    return Object.freeze({ scopeId: slot.registration.scopeId, generation: slot.registration.generation, capabilityRef: createHash("sha256").update(`self_edit_capability:${capability}`).digest("hex"), registrationDigest: createHash("sha256").update(JSON.stringify(sort(rest))).digest("hex") });
  };
  return { install, revoke, handle, installed };
}
