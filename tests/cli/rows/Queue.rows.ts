import type { Row } from "./Row";

const queued = { id: "req_2", sessionId: "ses_1", kind: "message", state: "queued", authorId: "u1", position: 1, content: { role: "user", content: [{ kind: "text", text: "and then?" }] }, createdAt: "2026-12-02T09:00:00.000Z" };

export const ROWS: readonly Row[] = [
  { name: "queue ls", argv: ["queue", "ls", "ses_1", "--all", "--limit", "20"], script: { "turns.queue.list": { items: [queued], nextCursor: null, depth: 1 } }, method: "turns.queue.list", params: { session_id: "ses_1", all: true, limit: 20 }, human: ["POS", "req_2", "and then?"], json: { items: [{ id: "req_2" }] } },
  { name: "queue rm", argv: ["queue", "rm", "ses_1", "req_2", "--yes"], script: { "turns.queue.withdraw": { request: { ...queued, state: "withdrawn" }, withdrawn: true } }, method: "turns.queue.withdraw", params: { session_id: "ses_1", request_id: "req_2" }, human: ["withdrew req_2"], json: { withdrawn: true } },
  { name: "queue promote", argv: ["queue", "promote", "ses_1", "req_2"], script: { "turns.queue.promote": { request: { ...queued, kind: "steer" } } }, method: "turns.queue.promote", params: { session_id: "ses_1", request_id: "req_2" }, human: ["promoted req_2 (now steer)"], json: { request: { kind: "steer" } } },
  { name: "queue edit", argv: ["queue", "edit", "ses_1", "req_2", "better"], script: { "turns.queue.edit.begin": { leaseId: "lse_1", expiresAt: "2026-12-02T09:05:00.000Z", request: queued }, "turns.queue.edit.commit": { request: queued, turn: null } }, method: "turns.queue.edit.begin", params: { session_id: "ses_1", request_id: "req_2" }, human: ["edited req_2"], json: { request: { id: "req_2" } } },
];
