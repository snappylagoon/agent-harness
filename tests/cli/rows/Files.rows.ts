import type { Row } from "./Row";
import { file } from "./Row";

const unitsPage = { sessionId: "ses_1", file: {}, units: [{ unitIndex: 1, kind: "page", label: "p1", text: "hello page", truncated: false }], nextCursor: null, truncated: false, chars: 10, maxChars: 100 };

export const ROWS: readonly Row[] = [
  ...[
    { flag: "--limit", value: "5", params: { limit: 5 } },
    { flag: "--max-chars", value: "400", params: { max_chars: 400 } },
    { flag: "--cursor", value: "c1", params: { cursor: "c1" } },
  ].map(({ flag, value, params }): Row => ({ name: `files read --units ${flag}`, argv: ["files", "read", "fil_1", "--units", flag, value], script: { "files.units.read": unitsPage }, method: "files.units.read", params: { file_id: "fil_1", ...params }, human: ["hello page"], json: { units: [{ text: "hello page" }] } })),
  { name: "files read --units --all", argv: ["files", "read", "fil_1", "--units", "--all"], script: { "files.units.read": unitsPage }, method: "files.units.read", params: { file_id: "fil_1" }, human: ["hello page"], json: { units: [{ text: "hello page" }], nextCursor: null } },
  { name: "files ls", argv: ["files", "ls", "ses_1"], script: { "files.list": { items: [file], nextCursor: null } }, method: "files.list", params: { session_id: "ses_1" }, human: ["report.pdf", "2.0 KB", "ready"], json: { items: [{ name: "report.pdf" }] } },
  { name: "files rm", argv: ["files", "rm", "fil_1", "--yes"], script: { "files.delete": { deleted: true } }, method: "files.delete", params: { file_id: "fil_1" }, human: ["deleted fil_1"], json: { deleted: true } },
  { name: "files read --units", argv: ["files", "read", "fil_1", "--units", "--from", "1"], script: { "files.units.read": { sessionId: "ses_1", file: {}, units: [{ unitIndex: 1, kind: "page", label: "p1", text: "hello page", truncated: false }], nextCursor: null, truncated: false, chars: 10, maxChars: 100 } }, method: "files.units.read", params: { file_id: "fil_1", from: 1 }, human: ["--- page 1: p1", "hello page"], json: { units: [{ text: "hello page" }] } },
  { name: "files show", argv: ["files", "show", "fil_1"], script: { "files.get": file }, method: "files.get", params: { file_id: "fil_1" }, human: ["fil_1", "report.pdf", "ready"], json: { id: "fil_1", ingestState: "ready" } },
];
