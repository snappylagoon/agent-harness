import { createClient } from "@hey-api/openapi-ts";

import config from "../openapi-ts.config.ts";

await createClient(config as never);
