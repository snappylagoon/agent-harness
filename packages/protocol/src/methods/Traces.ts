import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { FeedLine } from "../ws/Feed";
import { Count, Id, Timestamp } from "../wire/Primitives";
import { TraceNode } from "../wire/Views";

const str = z.string();

export const traces = methodsOf([
  defineMethod({
    method: "traces.turn.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/sessions/{session_id}/turns/{turn_id}/trace`, status: 200 },
    summary: "The spans of a turn's trace (never the store paths)",
    params: z.strictObject({ session_id: Id, turn_id: Id }),
    result: z.object({
      turn_id: Id,
      spans: z.array(
        z.object({
          id: Id,
          attempt: Count,
          format: str,
          event_count: Count,
          size_bytes: Count,
          started_at: Timestamp,
          ended_at: Timestamp.nullable(),
          complete: z.boolean().meta({ description: "Whether the writing process closed the span" }),
        }),
      ),
    }),
    errors: ["turn_not_found", "trace_not_configured"],
    scope: Scope.TracesRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "traces.turn.read",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/sessions/{session_id}/turns/{turn_id}/trace/lines`, status: 200, response: "ndjson" },
    summary: "The trace lines of a turn, one `{ v, c, e }` per line in seq order (application/x-ndjson)",
    params: z.strictObject({
      session_id: Id,
      turn_id: Id,
      attempt: z.number().int().min(0).optional().meta({ description: "Every span when absent" }),
      include_deltas: z.boolean().default(true),
    }),
    result: FeedLine,
    errors: ["turn_not_found", "trace_not_configured"],
    scope: Scope.TracesRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "traces.session.build",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/sessions/{session_id}/trace`, status: 200 },
    summary: "The explanation of a session from stored data alone: nodes with their parents and the plugin that served each step",
    params: z.strictObject({ session_id: Id }),
    result: z.object({
      session_id: Id,
      nodes: z.array(TraceNode),
      sessions: z.array(z.object({ id: Id, parent_session_id: Id.nullable(), agent_ref: str, session_type: str })),
      problems: z.array(z.unknown()).meta({ description: "Empty for a sound trace" }),
    }),
    errors: ["session_not_found", "trace_not_configured"],
    scope: Scope.TracesRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
