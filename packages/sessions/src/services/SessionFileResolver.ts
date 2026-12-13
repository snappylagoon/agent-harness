/**
 * The resolver a turn installs on its agent: it follows the `stored_file` references of the context just before a model call
 * (`IAiFileResolver`, core). Nothing it fetches is stored: the context keeps the references, so replay is byte-stable.
 *
 * - **Only this session's files.** The row must be live, of this session and its tenant, with the hash the reference names.
 *   A file of another session or tenant, a deleted row, a hash that differs, and a blob the store lost are all
 *   `file_not_found`: nothing says which, so nothing leaks.
 * - **Gate before the fetch.** The row's media type and size decide with the model's capabilities (`aiFileDelivery`, core): bytes,
 *   a labelled text part, or `file_unsupported` naming the file and the reason. The blob is read only after the gate says yes.
 * - **The extractors' text.** A document the model cannot take (`unsupportedFile`'s case) goes as the text of its units when it has
 *   them: ready units are read, and a file whose units are not ready is extracted now when an extractor is mounted (bounded by the
 *   extractor's limits and timeout; the units are stored for search unless `files.ingest` is off for the session). Each unit is under a
 *   heading naming the file and the unit ("report.pdf, page 3"), the whole capped by the shared helper at the model's text limit. A file
 *   with no units to offer (an image, a failed extraction, no extractors) ends the call `file_unsupported` as before (docs/FILES.md).
 * - The store is read outside any write: the row is read, then the blob.
 */
import { AiErrorCode, type IAiFileResolver, aiFileDelivery, storedFileBytesPart, storedFileError, storedFileTextPart } from "@agent-harness/core";
import { FileIngestState } from "../records";
import type { Session, SessionFile } from "../records";
import { filesPolicy } from "../SettingsLadder";
import { sessionConfigOf } from "./SessionSettings";
import { ingestFileNow } from "./SessionFileIngest";
import type { SessionEnv } from "./Support";

type CallError = ReturnType<typeof storedFileError>;

function notFound(fileId: string): CallError {
  return storedFileError(AiErrorCode.FileNotFound, `no file ${fileId} in this session`);
}

/** The one place a refused file ends the call; where an extractor's text will be offered instead. */
function unsupportedFile(row: SessionFile, reason: string): CallError {
  return storedFileError(AiErrorCode.FileUnsupported, `the file ${JSON.stringify(row.name)} (${row.mediaType}) cannot be sent to this model: ${reason}`);
}

/** The text of a document's units, each under a heading that names the file and the unit; null when it has none to offer. */
async function unitsText(env: SessionEnv, session: Session, row: SessionFile): Promise<string | null> {
  let units: readonly { readonly label: string; readonly text: string }[] | null = null;
  if (row.ingestState === FileIngestState.Ready) {
    units = await env.uow.sessionFileUnits.listByFile(row.id);
  } else if (row.ingestState === FileIngestState.Pending || row.ingestState === FileIngestState.Extracting || row.ingestState === FileIngestState.Skipped) {
    const policy = filesPolicy(await sessionConfigOf(env, session));
    units = await ingestFileNow(env, row, policy.ingest);
  }
  if (units === null || units.length === 0) {
    return null;
  }
  return units.map((unit) => `## ${row.name}, ${unit.label}\n${unit.text}`).join("\n\n");
}

/** The resolver of one session's turns. */
export function sessionFileResolver(env: SessionEnv, session: Session): IAiFileResolver {
  return {
    async resolve(ref, capabilities) {
      const store = env.files;
      const row = await env.uow.sessionFiles.get(ref.source.fileId);
      if (store === null || row === null || row.deletedAt !== null || row.sessionId !== session.id || row.tenant !== session.tenant || row.sha256 !== ref.source.sha256) {
        return notFound(ref.source.fileId);
      }
      const delivery = aiFileDelivery(capabilities, row);
      if (delivery.kind === "refused") {
        // the model cannot take the document: the text of its units, if it has any, goes instead
        const text = await unitsText(env, session, row);
        return text === null ? unsupportedFile(row, delivery.reason) : storedFileTextPart(row, text, capabilities);
      }
      const stream = await store.get(row.tenant, row.storeKey);
      if (stream === null) {
        console.warn(`file ${row.id} of session ${row.sessionId} has no blob in the file store (${row.storeKey})`);
        return notFound(row.id);
      }
      const data = new Uint8Array(await new Response(stream).arrayBuffer());
      if (delivery.kind === "text") {
        try {
          return storedFileTextPart(row, new TextDecoder("utf-8", { fatal: true }).decode(data), capabilities);
        } catch {
          return unsupportedFile(row, "it is not UTF-8 text");
        }
      }
      return data.length === 0 ? unsupportedFile(row, "it is empty") : storedFileBytesPart(ref, data);
    },
  };
}
