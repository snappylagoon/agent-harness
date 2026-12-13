import type { Row } from "./Row";

const tool = { name: "docs___search", description: "Search the docs", access: "read" };
const server = { id: "docs", transport: "http", target: "https://mcp.example.com/mcp", origin: "user", status: "connected", enabled: true, loading: "on_demand", error: null, tools: [tool], connectedAt: "2026-12-02T09:00:00.000Z" };

export const ROWS: readonly Row[] = [
  { name: "mcp ls", argv: ["mcp", "ls"], script: { "mcp.servers.list": { items: [server], nextCursor: null } }, method: "mcp.servers.list", params: {}, human: ["ID", "docs", "connected", "on_demand"], json: { items: [{ id: "docs" }] } },
  {
    name: "mcp connect",
    argv: ["mcp", "connect", "docs", "--server-url", "https://mcp.example.com/mcp", "--header", "Authorization=secret:env:DOCS_TOKEN", "--header", "X-Team=blue", "--trust-annotations"],
    script: { "mcp.servers.connect": server },
    method: "mcp.servers.connect",
    params: { server_id: "docs", url: "https://mcp.example.com/mcp", headers: { Authorization: "secret:env:DOCS_TOKEN", "X-Team": "blue" }, trust_annotations: true },
    human: ["id:", "docs", "docs___search"],
    json: { id: "docs", status: "connected" },
  },
  { name: "mcp disconnect", argv: ["mcp", "disconnect", "docs", "--yes"], script: { "mcp.servers.disconnect": { ...server, status: "idle" } }, method: "mcp.servers.disconnect", params: { server_id: "docs" }, human: ["disconnected docs (idle)"], json: { status: "idle" } },
  { name: "mcp rm", argv: ["mcp", "rm", "docs", "--yes"], script: { "mcp.servers.remove": {} }, method: "mcp.servers.remove", params: { server_id: "docs" }, human: ["removed docs"], json: {} },
  { name: "mcp loading", argv: ["mcp", "loading", "docs", "on-demand"], script: { "mcp.servers.set_loading": server }, method: "mcp.servers.set_loading", params: { server_id: "docs", loading: "on_demand" }, human: ["docs loads its tools on_demand"], json: { loading: "on_demand" } },
];
