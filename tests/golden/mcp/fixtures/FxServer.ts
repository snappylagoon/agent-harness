import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { fixtureServer } from "../../../mcp/Support";

await fixtureServer().connect(new StdioServerTransport());
