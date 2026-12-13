import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";
import { Id } from "../wire/Primitives";
import { Job, JobState } from "../wire/Views";

export const jobs = methodsOf([
  defineMethod({
    method: "jobs.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/sessions/{session_id}/jobs`, status: 200 },
    summary: "The background tool calls of a session, newest first",
    params: z.strictObject({
      session_id: Id,
      states: z.array(JobState).optional().meta({ description: "REST: repeated" }),
      limit: z.number().int().min(1).default(200),
    }),
    result: page(Job),
    errors: ["session_not_found"],
    scope: Scope.JobsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "jobs.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/jobs/{job_id}`, status: 200 },
    summary: "One job",
    params: z.strictObject({ job_id: Id }),
    result: Job,
    errors: ["job_not_found"],
    scope: Scope.JobsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "jobs.cancel",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/jobs/{job_id}/cancel`, status: 200 },
    summary: "Cancel a job (canceled: false when it had ended already)",
    params: z.strictObject({ job_id: Id }),
    result: z.object({ job: Job, canceled: z.boolean() }),
    errors: ["job_not_found", "session_forbidden"],
    scope: Scope.TurnsRun,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
