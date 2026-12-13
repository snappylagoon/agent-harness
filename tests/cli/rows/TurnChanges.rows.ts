import type { Row } from "./Row";

const stat = { path: "src/a.ts", status: "modified", added: 3, removed: 1 };
const list = { turns: [{ turnId: "trn_1", files: [stat], added: 3, removed: 1 }] };
const diff = { turnId: "trn_1", files: [{ ...stat, binary: false, hunks: [{ header: "@@ -1,2 +1,4 @@", lines: [{ kind: "same", text: "keep" }, { kind: "removed", text: "old" }, { kind: "added", text: "new" }] }] }] };
const undone = { undone: [{ path: "src/a.ts", status: "modified" }] };

export const ROWS: readonly Row[] = [
  { name: "sessions turn-changes ls", argv: ["sessions", "turn-changes", "ls", "ses_1"], script: { "sessions.turn_changes.list": list }, method: "sessions.turn_changes.list", params: { session_id: "ses_1" }, human: ["trn_1", "1", "3"], json: { turns: [{ turnId: "trn_1" }] } },
  { name: "sessions turn-changes ls off", argv: ["sessions", "turn-changes", "ls", "ses_1"], script: { "sessions.turn_changes.list": { off: "no_folder" } }, method: "sessions.turn_changes.list", params: { session_id: "ses_1" }, human: ["no turn changes: no_folder"], json: { off: "no_folder" } },
  { name: "sessions turn-changes diff", argv: ["sessions", "turn-changes", "diff", "ses_1", "trn_1", "--path", "src/a.ts"], script: { "sessions.turn_changes.diff": diff }, method: "sessions.turn_changes.diff", params: { session_id: "ses_1", turn_id: "trn_1", path: "src/a.ts" }, human: ["--- modified src/a.ts", "-old", "+new"], json: { turnId: "trn_1" } },
  { name: "sessions turn-changes undo --after", argv: ["sessions", "turn-changes", "undo", "ses_1", "trn_1", "--after", "--yes"], script: { "sessions.turn_changes.undo": undone }, method: "sessions.turn_changes.undo", params: { session_id: "ses_1", turn_id: "trn_1", after: true }, human: ["undone 1 file(s)", "modified src/a.ts"], json: { undone: [{ path: "src/a.ts" }] } },
  { name: "sessions turn-changes undo declined", argv: ["sessions", "turn-changes", "undo", "ses_1", "trn_1"], script: {}, method: "sessions.turn_changes.undo", params: { session_id: "ses_1", turn_id: "trn_1" }, human: [], json: {}, code: 2, stdin: ["n"], declined: true },
];
