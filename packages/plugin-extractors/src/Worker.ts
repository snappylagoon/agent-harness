import { registerWorkerExtractors, startExtractWorker } from "@agent-harness/plugin-sdk";

import { defaultExtractors } from "./index";

registerWorkerExtractors(defaultExtractors());
startExtractWorker();
