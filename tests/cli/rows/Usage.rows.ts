import type { Row } from "./Row";

const row = { key: "default", sessions: 2, turns: 4, inputTokens: 100, outputTokens: 50, costUsd: "0.0300", unpricedTurns: 1 };
const report = { "usage.report": { rows: [row] } };
const active = { "usage.active": { byState: { running: 2, awaiting_approval: 1 }, total: 3 } };

// The filters map one by one to the wire; the same table is used for both commands.
const FILTERS = [
  { flags: ["--owner", "u1"], wire: { owner_id: "u1" } },
  { flags: ["--agent", "default"], wire: { agent_ref: "default" } },
  { flags: ["--type", "chat"], wire: { session_type: "chat" } },
  { flags: ["--trigger", "manual"], wire: { trigger: "manual" } },
  { flags: ["--source", "api"], wire: { source: "api" } },
  { flags: ["--label", "team=a", "--label", "env=x=y"], wire: { labels: { team: "a", env: "x=y" } } },
  { flags: ["--from", "2026-12-01T00:00:00Z", "--to", "2026-12-02T00:00:00Z"], wire: { started_from: "2026-12-01T00:00:00Z", started_to: "2026-12-02T00:00:00Z" } },
] as const;

export const ROWS: readonly Row[] = [
  { name: "usage", argv: ["usage"], script: report, method: "usage.report", params: {}, human: ["default", "$0.0300", "totals", "unpriced turns"], json: { rows: [{ key: "default", turns: 4 }] } },
  { name: "usage --by label --label-key", argv: ["usage", "--by", "label", "--label-key", "team"], script: report, method: "usage.report", params: { group_by: "label", label_key: "team" }, human: ["default"], json: { rows: [{ inputTokens: 100 }] } },
  ...FILTERS.map(
    (f): Row => ({ name: `usage ${f.flags.join(" ")}`, argv: ["usage", ...f.flags], script: report, method: "usage.report", params: f.wire, human: ["totals"], json: { rows: [{ key: "default" }] } }),
  ),
  { name: "usage active", argv: ["usage", "active"], script: active, method: "usage.active", params: {}, human: ["running", "awaiting_approval", "total: 3"], json: { total: 3 } },
  ...FILTERS.map(
    (f): Row => ({ name: `usage active ${f.flags.join(" ")}`, argv: ["usage", "active", ...f.flags], script: active, method: "usage.active", params: f.wire, human: ["total: 3"], json: { total: 3 } }),
  ),
];
