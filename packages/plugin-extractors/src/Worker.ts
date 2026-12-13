// The worker entry of a build that bundles the host into one file (docs/COMPILED_BUILD.md): it lists the shipped extractors by name,
// then loads the product's worker, which finds them there instead of importing `spec.module` (in a bundle every file's
// `import.meta.url` is the executable's). Build it as an extra entry point and name where it lands with `FileExtractors({ workerUrl })`.
// No top-level `await`: a job posted before `onmessage` is set is lost.
import { registerWorkerExtractors } from "@agent-harness/sessions/files/Extractor";
import "@agent-harness/sessions/files/ExtractWorker";

import { defaultExtractors } from "./index";

registerWorkerExtractors(defaultExtractors());
