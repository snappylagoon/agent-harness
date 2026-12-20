import { registerWorkerExtractors } from "@agent-harness/sessions/files/Extractor";
import "@agent-harness/sessions/files/ExtractWorker";

import { defaultExtractors } from "./index";

registerWorkerExtractors(defaultExtractors());
