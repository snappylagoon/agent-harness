import type { Row } from "./Row";

const view = { name: "session_search", description: "Search sessions", access: "read", enabled: true, workspace: null, plugin: "memory", server: null, tokens: 120, groups: ["access:read", "plugin:memory"] };

export const ROWS: readonly Row[] = [
  { name: "tools ls", argv: ["tools", "ls", "--session", "ses_1"], script: { "tools.list": { items: [view], nextCursor: null } }, method: "tools.list", params: { session_id: "ses_1" }, human: ["NAME", "session_search", "read", "yes"], json: { items: [{ name: "session_search" }] } },
  { name: "tools show", argv: ["tools", "show", "session_search"], script: { "tools.get": { tool: { ...view, inputSchema: { type: "object" }, outputSchema: null } } }, method: "tools.get", params: { name: "session_search" }, human: ["access:", "input schema:", '"type":"object"'], json: { tool: { name: "session_search" } } },
];
