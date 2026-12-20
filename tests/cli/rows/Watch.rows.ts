import type { Row } from "./Row";

export const ROWS: readonly Row[] = [
  { name: "approvals wait", argv: ["approvals", "wait", "--timeout", "5"], script: { "approvals.waiting": { items: [{ sessionId: "ses_1", turnId: "trn_1", turnState: "awaiting_approval", kind: "approval", askId: "approve:t1", tool: "shell", input: {}, title: "Run ls", description: "" }], nextCursor: null } }, method: "approvals.waiting", params: { limit: 500 }, human: ["approve:t1", "shell", "Run ls"], json: { items: [{ askId: "approve:t1" }] } },
  { name: "jobs wait (none running)", argv: ["jobs", "wait", "ses_1"], script: { "jobs.list": { items: [], nextCursor: null } }, method: "jobs.list", params: { session_id: "ses_1", states: ["running"] }, human: ["no running jobs"], json: { items: [] } },
];
