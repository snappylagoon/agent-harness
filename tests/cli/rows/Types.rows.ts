import type { Row } from "./Row";

const settings = { sessionType: "chat", version: 3, config: { agent: { maxSteps: 20 } }, runtime: { graph: "default", harness: null }, createdAt: "2026-12-02T09:00:00.000Z", createdBy: "u1" };

const diff = { from: 2, to: 3, identical: false, changes: [{ path: "agent.maxSteps", op: "replace", before: 10, after: 20 }], text: [] };

export const ROWS: readonly Row[] = [
  { name: "session-types settings diff", argv: ["session-types", "settings", "diff", "chat", "2", "3"], script: { "session_types.settings.diff": diff }, method: "session_types.settings.diff", params: { code: "chat", from: 2, to: 3 }, human: ["version 2 -> 3", "agent.maxSteps", "replace"], json: { from: 2, to: 3, identical: false } },
  { name: "session-types settings restore", argv: ["session-types", "settings", "restore", "chat", "2", "--yes", "--expected-version", "3"], script: { "session_types.settings.restore": { settings, changed: true } }, method: "session_types.settings.restore", params: { code: "chat", version: 2, expected_version: 3 }, human: ["restored: chat is at version 3"], json: { changed: true } },
  { name: "session-types ls", argv: ["session-types", "ls", "--active"], script: { "session_types.list": { items: [{ code: "chat", name: "Chat", description: "Plain chat", active: true }] } }, method: "session_types.list", params: { active_only: true }, human: ["CODE", "chat", "Plain chat"], json: { items: [{ code: "chat" }] } },
  { name: "session-types show", argv: ["session-types", "show", "chat"], script: { "session_types.get": { sessionType: { code: "chat", name: "Chat", description: "Plain chat", active: true } } }, method: "session_types.get", params: { code: "chat" }, human: ["code:", "Chat", "Plain chat"], json: { sessionType: { code: "chat" } } },
  { name: "session-types settings show", argv: ["session-types", "settings", "show", "chat", "--version", "3"], script: { "session_types.settings.get": { settings } }, method: "session_types.settings.get", params: { code: "chat", version: 3 }, human: ["version:", "3", "maxSteps"], json: { settings: { version: 3 } } },
  { name: "session-types settings versions", argv: ["session-types", "settings", "versions", "chat"], script: { "session_types.settings.versions": { items: [settings] } }, method: "session_types.settings.versions", params: { code: "chat" }, human: ["VERSION", "3", "default"], json: { items: [{ version: 3 }] } },
];
