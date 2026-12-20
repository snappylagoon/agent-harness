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

function unsupportedFile(row: SessionFile, reason: string): CallError {
  return storedFileError(AiErrorCode.FileUnsupported, `the file ${JSON.stringify(row.name)} (${row.mediaType}) cannot be sent to this model: ${reason}`);
}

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
