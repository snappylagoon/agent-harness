import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveEmbedding } from "@agent-harness/plugin-seams/Embedding";
import { liveExtractors } from "@agent-harness/plugin-seams/Extractors";
import { liveFiles } from "@agent-harness/plugin-seams/Files";
import { liveScreen } from "@agent-harness/plugin-seams/Screen";
import { liveTrace } from "@agent-harness/plugin-seams/TraceStore";

import type { HostSeams } from "./HostSeams";

/**
 * The host composition root of the seam plugins: the one host runtime module
 * that wires the concrete plugin-seams live accessors into the narrow
 * {@link HostSeams} contract. The accessors delegate on every call to the
 * plugin's live lookup, so seam service resolution stays lazy and follows the
 * mounted source or bundled seam identity.
 */
export const hostSeams = {
  access: liveAccess,
  embedding: liveEmbedding,
  extractors: liveExtractors,
  files: liveFiles,
  screen: liveScreen,
  trace: liveTrace,
} satisfies HostSeams;
