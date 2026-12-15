import type { Row } from "./Row";

const group = { id: "browsing", name: "Browsing", description: "", kind: "custom", members: ["browser_*"], memberCount: 3, enabledCount: 2, tokens: 300, tools: ["browser_open"] };

export const ROWS: readonly Row[] = [
  { name: "tool-groups ls", argv: ["tool-groups", "ls", "--session", "ses_1"], script: { "tool_groups.list": { items: [group], nextCursor: null } }, method: "tool_groups.list", params: { session_id: "ses_1" }, human: ["ID", "browsing", "custom", "300"], json: { items: [{ id: "browsing" }] } },
  { name: "tool-groups put", argv: ["tool-groups", "put", "Browsing", "--member", "browser_*"], script: { "tool_groups.put": { group } }, method: "tool_groups.put", params: { name: "Browsing", members: ["browser_*"] }, human: ["saved browsing", "3 tool(s)"], json: { group: { id: "browsing" } } },
  { name: "tool-groups rm", argv: ["tool-groups", "rm", "browsing", "--yes"], script: { "tool_groups.delete": { removed: true } }, method: "tool_groups.delete", params: { group_id: "browsing" }, human: ["removed browsing"], json: { removed: true } },
];
