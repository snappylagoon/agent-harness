import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Count } from "../wire/Primitives";

const kindCounts = z.object({ claimed: Count, embedded: Count, failed: Count, given_up: Count });

export const DrainOutcome = z.object({
  claimed: Count,
  embedded: Count,
  failed: Count,
  given_up: Count,
  calls: Count,
  vectors: Count,
  skipped: Count,
  resolved: Count,
  unresolved: Count,
  judged: Count,
  superseded: Count,
  tombstoned: Count,
  scan_cut: z.unknown(),
  by_kind: z.object({ memory_fact: kindCounts, edge: kindCounts, turn_summary: kindCounts, file_unit: kindCounts }),
  passes: Count,
  extraction: z
    .object({ claimed: Count, ready: Count, failed: Count, unsupported: Count, retried: Count, left: Count, units: Count, passes: Count })
    .nullable(),
});

export const admin = methodsOf([
  defineMethod({
    method: "admin.files.collect",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/admin/files/collect`, status: 200 },
    summary: "Delete the blobs no live file references, once, now (host-wide; safe to run twice)",
    params: z.strictObject({ limit: z.number().int().min(1).default(100).meta({ description: "Blobs a pass takes" }) }),
    result: z.object({ examined: Count, released: Count, kept: Count, rows_purged: Count, failed: Count }),
    errors: ["files_not_configured"],
    scope: Scope.AdminOperator,
    host: "collectFiles",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
  defineMethod({
    method: "admin.drain",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/admin/drain`, status: 200 },
    summary: "Extract attached documents, then embed what the journal queued, once, now (null with neither an embedding nor extractors)",
    params: z.strictObject({}),
    result: DrainOutcome.nullable(),
    errors: [],
    scope: Scope.AdminOperator,
    host: "drain",
    hostStatus: "EXISTS",
    idempotent: false,
  }),
  defineMethod({
    method: "host.drain",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/host/drain`, status: 200 },
    summary:
      "Get the host ready to stop: new turns are refused (shutting_down), running turns end or wait, the rest are cancelled after the timeout, with subagents and jobs (idempotent; not admin.drain, which is the embedder's)",
    params: z.strictObject({
      timeout_seconds: z.number().int().min(0).default(30).meta({ description: "How long running turns may take to end or wait" }),
      cancel_after_timeout: z.boolean().default(true).meta({ description: "Cancel what still runs when the time is up" }),
      restart: z.boolean().default(false).meta({ description: "The host is about to be replaced: publish host.restarting first" }),
      pending_swap: z.string().min(1).optional().meta({ description: "The swap this restart belongs to, told in host.restarting" }),
    }),
    result: z.object({
      draining: z.literal(true),
      turns_ended: Count,
      turns_waiting: Count,
      turns_cancelled: Count,
      subagents_cancelled: Count,
      delegates_cancelled: Count.meta({ description: "Legacy alias of subagents_cancelled" }),
      jobs_cancelled: Count,
      turns_running: Count,
      timed_out: z.boolean(),
      restarting: z.boolean(),
      errors: z.array(z.string()),
    }),
    errors: [],
    scope: Scope.AdminOperator,
    host: "hostDrain",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
]);
