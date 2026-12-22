import { Database } from "bun:sqlite";

import { denseTextTokens } from "../packages/core/src/ChunkTokens";
import { yamlText } from "../packages/core/src/Yaml";

const path = process.argv[2] ?? "work/db/agent.db";
const READ_CHARS = Number(process.env["READ_CHARS"] ?? 12000);
const db = new Database(path, { readonly: true });
const started = Date.now();
const step = (text: string): void => console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${text}`);

type Part = Record<string, unknown>;
type Message = { message_id: string; role: string; parts: Part[]; truncated?: true };

function partsOf(content: any[], room: { left: number }): Part[] {
  const take = (text: string): string => { const cut = text.slice(0, Math.max(0, room.left)); room.left -= cut.length; return cut; };
  const out: Part[] = [];
  for (const part of content ?? []) {
    if (part.kind === "text") out.push({ kind: "text", text: take(String(part.text ?? "")) });
    else if (part.kind === "tool_use") out.push({ kind: "tool_use", tool_use_id: part.toolUseId, name: part.name, input: take(JSON.stringify(part.input ?? {})) });
    else if (part.kind === "tool_result") out.push({ kind: "tool_result", tool_use_id: part.toolUseId, is_error: part.isError === true, output: take(String(part.output ?? "")) });
    else if (part.kind === "reasoning") out.push({ kind: "reasoning", chars: String(part.text ?? "").length });
  }
  return out;
}

const turns = db.query("select id, session_id, depth from session_turns where state = 'final_answer' order by session_id, depth limit 4000").all() as { id: string; session_id: string; depth: number }[];
const messagesOf = (turnId: string): { id: string; message: any }[] =>
  (db.query("select id, message from session_messages where turn_id = ? order by sequence").all(turnId) as { id: string; message: string }[])
    .map((row) => ({ id: row.id, message: JSON.parse(row.message) }))
    .filter((row) => row.message.role === "user" || row.message.role === "assistant");

type Case = { readonly name: string; readonly wire: unknown };
const cases: Case[] = [];
const bySession = new Map<string, typeof turns>();
for (const turn of turns) bySession.set(turn.session_id, [...(bySession.get(turn.session_id) ?? []), turn]);
const sessions = [...bySession.entries()].filter(([, list]) => list.length >= 5).slice(0, 12);
step(`${sessions.length} sessions with 5 or more settled turns`);

for (const [sessionId, list] of sessions) {
  const full = list.slice(0, 5).map((turn) => {
    const room = { left: READ_CHARS };
    return { turn_id: turn.id, position: turn.depth, messages: messagesOf(turn.id).map((row): Message => ({ message_id: row.id, role: row.message.role, parts: partsOf(row.message.content, room) })) };
  });
  cases.push({ name: `read turn_full ×5 · ${sessionId.slice(0, 8)}`, wire: { session_id: sessionId, truncated: false, chars: READ_CHARS, max_chars: READ_CHARS, next_cursor: null, turns: full } });

  const edges = list.slice(0, 20).map((turn) => {
    const rows = messagesOf(turn.id);
    const room = { left: 4000 };
    const pick = [rows[0], rows[rows.length - 1]].filter((row): row is NonNullable<typeof row> => row !== undefined);
    return { turn_id: turn.id, position: turn.depth, edges: pick.map((row, index) => ({ edge: index === 0 ? "first" : "last", message_id: row.id, role: row.message.role, parts: partsOf(row.message.content, room) })) };
  });
  cases.push({ name: `read turn_edges ×20 · ${sessionId.slice(0, 8)}`, wire: { session_id: sessionId, truncated: false, chars: 4000, max_chars: 4000, next_cursor: null, turns: edges } });

  const hits = list.slice(0, 10).flatMap((turn) => {
    const row = messagesOf(turn.id)[0];
    const text = row === undefined ? "" : (row.message.content ?? []).filter((part: any) => part.kind === "text").map((part: any) => part.text).join("\n");
    return text === "" ? [] : [{ kind: "turn_edge", session_id: sessionId, turn_id: turn.id, position: turn.depth, edge: "first", path: `sessions/${sessionId}/turns/${turn.depth}/first`, snippet: text.slice(0, 240), relevance: 0.5, semantic: false }];
  });
  cases.push({ name: `search hits ×10 · ${sessionId.slice(0, 8)}`, wire: { mode: "hybrid", semantic: false, truncated: false, hits } });
}

const rows: { name: string; jsonChars: number; yamlChars: number; jsonTok: number; yamlTok: number; ok: boolean }[] = [];
for (const item of cases) {
  const json = JSON.stringify(item.wire, null, 2);
  const yaml = yamlText(item.wire);
  const ok = JSON.stringify(Bun.YAML.parse(yaml)) === JSON.stringify(JSON.parse(json));
  rows.push({ name: item.name, jsonChars: json.length, yamlChars: yaml.length, jsonTok: denseTextTokens(json), yamlTok: denseTextTokens(yaml), ok });
}
step(`${rows.length} cases measured`);

const kinds = new Map<string, typeof rows>();
for (const row of rows) { const kind = row.name.split(" · ")[0]!; kinds.set(kind, [...(kinds.get(kind) ?? []), row]); }
const sum = (list: typeof rows, pick: (row: (typeof rows)[number]) => number): number => list.reduce((total, row) => total + pick(row), 0);
console.log("\n| Case | Cases | JSON chars | YAML chars | Chars saved | JSON tokens | YAML tokens | Tokens saved | Round trip |");
console.log("|---|---|---|---|---|---|---|---|---|");
for (const [kind, list] of kinds) {
  const jc = sum(list, (r) => r.jsonChars), yc = sum(list, (r) => r.yamlChars), jt = sum(list, (r) => r.jsonTok), yt = sum(list, (r) => r.yamlTok);
  console.log(`| ${kind} | ${list.length} | ${jc} | ${yc} | ${((1 - yc / jc) * 100).toFixed(1)}% | ${jt} | ${yt} | ${((1 - yt / jt) * 100).toFixed(1)}% | ${list.every((r) => r.ok) ? "all equal" : "MISMATCH"} |`);
}
const all = rows;
const jt = sum(all, (r) => r.jsonTok), yt = sum(all, (r) => r.yamlTok);
console.log(`\nAll cases: tokens ${jt} -> ${yt} (${((1 - yt / jt) * 100).toFixed(1)}% saved); worst case ${Math.min(...all.map((r) => (1 - r.yamlTok / r.jsonTok) * 100)).toFixed(1)}%, best ${Math.max(...all.map((r) => (1 - r.yamlTok / r.jsonTok) * 100)).toFixed(1)}%`);
if (!all.every((r) => r.ok)) { console.log("STALE: round trip mismatch"); process.exit(1); }
