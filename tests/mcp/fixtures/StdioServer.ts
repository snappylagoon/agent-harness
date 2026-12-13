import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { fixtureServer } from "../Support";

// A real MCP server as a process, for the tests that start one with a command: `bun tests/mcp/fixtures/StdioServer.ts`.
await fixtureServer().connect(new StdioServerTransport());
