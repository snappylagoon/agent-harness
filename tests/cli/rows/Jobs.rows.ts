import type { Row } from "./Row";

const job = { id: "job_1", sessionId: "ses_1", turnId: "trn_1", callId: "call_1", tool: "bash", state: "running", callerId: null, output: null, error: null, childSessionId: null, startedAt: "2026-12-02T09:00:00.000Z", finishedAt: null, deliveredAt: null, delivery: null, deliveredTurnId: null };

export const ROWS: readonly Row[] = [
  { name: "jobs ls", argv: ["jobs", "ls", "ses_1", "--state", "running", "--state", "lost", "--limit", "5"], script: { "jobs.list": { items: [job], nextCursor: null } }, method: "jobs.list", params: { session_id: "ses_1", states: ["running", "lost"], limit: 5 }, human: ["job_1", "bash", "running"], json: { items: [{ id: "job_1" }] } },
  { name: "jobs show", argv: ["jobs", "show", "job_1"], script: { "jobs.get": job }, method: "jobs.get", params: { job_id: "job_1" }, human: ["job_1", "bash", "running"], json: { id: "job_1", tool: "bash" } },
  { name: "jobs cancel", argv: ["jobs", "cancel", "job_1", "--yes"], script: { "jobs.cancel": { job: { ...job, state: "canceled" }, canceled: true } }, method: "jobs.cancel", params: { job_id: "job_1" }, human: ["canceled job_1"], json: { canceled: true } },
];
