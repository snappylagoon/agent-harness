import { DOCUMENT_KINDS } from "@agent-harness/protocol";

import type { Row } from "./Row";

// The history, diff and restore commands of the four file-backed kinds: one table of groups, the same rows for each.
const version = (n: number, extra: Record<string, unknown> = {}) => ({ kind: "x", key: "k", version: n, contentHash: "h", parentVersion: null, restoredFrom: null, renamedFrom: null, author: "ann", source: "cli", note: "tighter", redacted: false, purged: false, createdAt: "2026-12-02T09:00:00.000Z", ...extra });
const diff = { from: 1, to: 2, identical: false, changes: [{ path: "/model", op: "replace", before: "a", after: "b" }], text: [{ path: "/instructions", hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-old line", "+new line"] }] }] };

const GROUPS: readonly { readonly group: string; readonly kind: (typeof DOCUMENT_KINDS)[number]; readonly key: string }[] = [
  { group: "agents", kind: DOCUMENT_KINDS[0], key: "user:researcher" },
  { group: "prompts", kind: DOCUMENT_KINDS[1], key: "op_summarize" },
  { group: "skills", kind: DOCUMENT_KINDS[2], key: "review" },
  { group: "mcp", kind: DOCUMENT_KINDS[3], key: "docs" },
];

export const ROWS: readonly Row[] = GROUPS.flatMap(({ group, kind, key }): Row[] => [
  { name: `${group} history`, argv: [group, "history", key], script: { "versions.list": { items: [version(2, { restoredFrom: 1, redacted: true }), version(1)], nextCursor: null } }, method: "versions.list", params: { kind, key }, human: ["VERSION", "ann", "tighter", "restored-from v1", "redacted"], json: { items: [{ version: 2 }, { version: 1 }] } },
  { name: `${group} diff`, argv: [group, "diff", key, "1", "latest"], script: { "versions.diff": diff }, method: "versions.diff", params: { kind, key, from: "1", to: "latest" }, human: ["v1 -> v2", "-old line", "+new line", "replace /model"], json: { changes: [{ path: "/model" }] } },
  { name: `${group} restore`, argv: [group, "restore", key, "1", "--yes", "--note", "back", "--expected-version", "2"], script: { "versions.restore": { restoredFrom: 1, version: version(3), changed: true } }, method: "versions.restore", params: { kind, key, version: "1", expected_version: 2, note: "back" }, human: ["restored v1 as v3"], json: { restoredFrom: 1, changed: true } },
  { name: `${group} restore declined`, argv: [group, "restore", key, "1"], script: {}, method: "versions.restore", params: { kind, key, version: "1" }, human: [], json: {}, code: 2, stdin: ["n"], declined: true },
]);
