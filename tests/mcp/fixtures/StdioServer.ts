import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { fixtureServer } from "../Support";

await fixtureServer().connect(new StdioServerTransport());
