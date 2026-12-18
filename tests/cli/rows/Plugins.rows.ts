import type { Row } from "./Row";

export const ROWS: readonly Row[] = [
  { name: "plugins ls", argv: ["plugins", "ls"], script: { "plugins.list": { items: [{ id: "memory", module: "@agent-harness/memory", registries: ["tools", "skills"], version: "1.0.0", status: "mounted", trust: "bundled", capabilities: [] }], nextCursor: null } }, method: "plugins.list", params: {}, human: ["ID", "memory", "mounted", "tools,skills"], json: { items: [{ id: "memory" }] } },
];
