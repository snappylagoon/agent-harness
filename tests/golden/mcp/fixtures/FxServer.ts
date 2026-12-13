import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { fixtureServer } from "../../../mcp/Support";

// The deterministic stdio MCP server of the golden tests, started as `bun <this file>`: the tools `echo`, `add` and `delete_all` (3 tools).
// `mcp_install` names it `fx`, so a model sees `fx___echo`, `fx___add` and `fx___delete_all` (which no test may ever call).
await fixtureServer().connect(new StdioServerTransport());
