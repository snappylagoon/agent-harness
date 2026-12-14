/** Fixed loopback transport for the Driver's metadata-only discovery ports. The capability is sent only in its fixed header and never echoed. */
import { SELF_EDIT_DISCOVERY_CAPABILITY_HEADER, SelfEditDiscoveryPrivatePath } from "@agent-harness/api";
import { selfEditDiscoveryEventSchema, selfEditDiscoveryPageSchema } from "@agent-harness/core";
import { isBusGap } from "@agent-harness/event-bus";
import { z } from "zod";
import type { SelfEditDriverDiscoveryPorts } from "./DriverDiscovery";

export const SELF_EDIT_TRANSPORT_SCAN_MAX_BYTES = 128 * 1024, SELF_EDIT_TRANSPORT_FRAME_MAX_BYTES = 4096, SELF_EDIT_TRANSPORT_TIMEOUT_MS = 10000;
/** Fixed, capability-free failure codes: nothing from a response or the capability reaches a message. */
export const SelfEditTransportFailure = { Endpoint: "driver_transport_endpoint_refused", Capability: "driver_transport_capability_invalid", Refused: "driver_transport_refused", Bounds: "driver_transport_bound",
  Malformed: "driver_transport_malformed", Unavailable: "driver_transport_unavailable" } as const;
const fail = (code: (typeof SelfEditTransportFailure)[keyof typeof SelfEditTransportFailure]) => new Error(code);
const id = z.string().min(1).max(128), count = z.number().int().nonnegative().safe();
const hintWire = z.strictObject({ job_id: id, session_id: id, attempt: count, revision: count, phase: z.string() });
const pageWire = z.strictObject({ jobs: z.array(hintWire), next_job_id: id.nullable(), complete: z.boolean(), cursor: count });
const eventWire = z.strictObject({ cursor: count, job: hintWire });
const hintOf = (w: z.infer<typeof hintWire>) => ({ jobId: w.job_id, sessionId: w.session_id, attempt: w.attempt, revision: w.revision, phase: w.phase });

/** Only 127.0.0.1 and ::1 over http, no credentials, path, query or fragment. Returns the origin. */
export function loopbackOrigin(endpoint: string): string {
  let url: URL;
  try { url = new URL(endpoint); } catch { throw fail(SelfEditTransportFailure.Endpoint); }
  if (url.protocol !== "http:" || (url.hostname !== "127.0.0.1" && url.hostname !== "[::1]") || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw fail(SelfEditTransportFailure.Endpoint);
  return url.origin;
}

export function bindDriverDiscoveryTransport(input: { endpoint: string; capability: string; fetch?: typeof fetch; signal: AbortSignal; timeoutMs?: number }): Pick<SelfEditDriverDiscoveryPorts, "scan" | "subscribe"> {
  const origin = loopbackOrigin(input.endpoint);
  if (!/^[a-f0-9]{64}$/.test(input.capability)) throw fail(SelfEditTransportFailure.Capability);
  const doFetch = input.fetch ?? fetch, timeout = input.timeoutMs ?? SELF_EDIT_TRANSPORT_TIMEOUT_MS;
  const post = async (path: string, body: unknown, signal: AbortSignal, deadline: boolean): Promise<Response> => {
    const signals = [signal, input.signal, ...(deadline ? [AbortSignal.timeout(timeout)] : [])];
    let response: Response;
    try {
      response = await doFetch(origin + path, { method: "POST", redirect: "manual", cache: "no-store", signal: AbortSignal.any(signals),
        headers: { "content-type": "application/json", [SELF_EDIT_DISCOVERY_CAPABILITY_HEADER]: input.capability }, body: JSON.stringify(body) });
    } catch { throw fail(SelfEditTransportFailure.Unavailable); }
    if (response.status !== 200 || response.redirected) { void response.body?.cancel().catch(() => undefined); throw fail(SelfEditTransportFailure.Refused); }
    return response;
  };
  async function* lines(response: Response, max: number, total: number | null): AsyncGenerator<string> {
    const reader = response.body?.getReader();
    if (!reader) throw fail(SelfEditTransportFailure.Malformed);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let buffer = "", bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (total !== null && bytes > total) throw fail(SelfEditTransportFailure.Bounds);
        try { buffer += decoder.decode(value, { stream: true }); } catch { throw fail(SelfEditTransportFailure.Malformed); }
        for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
          const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
          if (new TextEncoder().encode(line).byteLength > max) throw fail(SelfEditTransportFailure.Bounds);
          yield line;
        }
        if (new TextEncoder().encode(buffer).byteLength > max) throw fail(SelfEditTransportFailure.Bounds);
      }
      if (buffer) yield buffer;
    } finally { await reader.cancel().catch(() => undefined); }
  }
  const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { throw fail(SelfEditTransportFailure.Malformed); } };
  return {
    async scan({ afterJobId, limit, signal }) {
      const response = await post(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: afterJobId, limit }, signal, true);
      let text = "";
      try { for await (const chunk of lines(response, SELF_EDIT_TRANSPORT_SCAN_MAX_BYTES, SELF_EDIT_TRANSPORT_SCAN_MAX_BYTES)) text += chunk; }
      catch (error) { throw error instanceof Error && error.message.startsWith("driver_transport_") ? error : fail(SelfEditTransportFailure.Unavailable); }
      const wire = pageWire.safeParse(parse(text));
      if (!wire.success) throw fail(SelfEditTransportFailure.Malformed);
      const page = selfEditDiscoveryPageSchema.safeParse({ jobs: wire.data.jobs.map(hintOf), nextJobId: wire.data.next_job_id, complete: wire.data.complete, cursor: wire.data.cursor });
      if (!page.success) throw fail(SelfEditTransportFailure.Malformed);
      return page.data;
    },
    async *subscribe({ after, signal }) {
      const joined = AbortSignal.any([signal, input.signal]);
      try {
        const response = await post(SelfEditDiscoveryPrivatePath.Events, { after }, signal, false);
        for await (const line of lines(response, SELF_EDIT_TRANSPORT_FRAME_MAX_BYTES, null)) {
          if (joined.aborted) return;
          const value = parse(line);
          if (isBusGap(value)) { yield value; continue; }
          const wire = eventWire.safeParse(value);
          const event = wire.success ? selfEditDiscoveryEventSchema.safeParse({ cursor: wire.data.cursor, job: hintOf(wire.data.job) }) : null;
          if (!event?.success) throw fail(SelfEditTransportFailure.Malformed);
          yield event.data;
        }
      } catch (error) { if (joined.aborted) return; throw error; }
    },
  };
}
