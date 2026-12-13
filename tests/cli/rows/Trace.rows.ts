import type { Row } from "./Row";

const line = { v: 1, c: "marker", e: { kind: "feed.end" } };
const span = { id: "spn_1", attempt: 0, format: "ndjson", eventCount: 12, sizeBytes: 900, startedAt: "2026-12-02T09:00:00.000Z", endedAt: null, complete: false };
const node = { id: "n1", kind: "turn", parentId: null, sessionId: "ses_1", turnId: "trn_1", at: "2026-12-02T09:00:00.000Z", endedAt: null, durationMs: 40, title: "first turn", data: {}, provenance: [] };
const child = { ...node, id: "n2", kind: "tool_call", parentId: "n1", durationMs: null, title: "read_file" };
const build = { "traces.session.build": { sessionId: "ses_1", nodes: [node, child], sessions: [], problems: [] } };

export const ROWS: readonly Row[] = [
  { name: "trace read", argv: ["trace", "read", "ses_1", "trn_1"], script: { "traces.turn.read": [line] }, method: "traces.turn.read", params: { session_id: "ses_1", turn_id: "trn_1" }, human: [JSON.stringify(line)], json: line },
  { name: "trace read --attempt --no-deltas", argv: ["trace", "read", "ses_1", "trn_1", "--attempt", "2", "--no-deltas"], script: { "traces.turn.read": [line] }, method: "traces.turn.read", params: { session_id: "ses_1", turn_id: "trn_1", attempt: 2, include_deltas: false }, human: [JSON.stringify(line)], json: line },
  { name: "trace show", argv: ["trace", "show", "ses_1", "trn_1"], script: { "traces.turn.get": { turnId: "trn_1", spans: [span] } }, method: "traces.turn.get", params: { session_id: "ses_1", turn_id: "trn_1" }, human: ["spn_1", "ndjson", "12", "no"], json: { spans: [{ id: "spn_1" }] } },
  { name: "trace session", argv: ["trace", "session", "ses_1"], script: build, method: "traces.session.build", params: { session_id: "ses_1" }, human: ["turn: first turn (40 ms)", "  tool_call: read_file", "no problems"], json: { sessionId: "ses_1" } },
];
