// Child process of Generate.ts: runs the generator with the TypeScript compiler API shim loaded
// (bun --preload scripts/TsLegacy.ts). The prepared spec path and the output folder arrive in the
// environment (OPENROUTER_GEN_INPUT, OPENROUTER_GEN_OUTPUT), which openapi-ts.config.ts reads.
import { createClient } from "@hey-api/openapi-ts";

import config from "../openapi-ts.config.ts";

await createClient(config as never);
