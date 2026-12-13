import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { cursorParam, limitParam, page } from "../wire/Pagination";
import { Count, Id } from "../wire/Primitives";
import { FileIngestState, FileUnit, FileView } from "../wire/Views";

const str = z.string();

/** The file a unit read names. */
export const FileBrief = z.object({
  file_id: Id,
  name: str,
  media_type: str,
  ingest_state: FileIngestState,
  ingest_error: str.nullable(),
  unit_count: Count,
});

/** The bytes of a file: a REST response body, never JSON. */
const bytes = str.meta({ format: "binary", description: "The bytes of the file, as the response body" });

export const files = methodsOf([
  defineMethod({
    method: "files.attach",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/sessions/{session_id}/files`, status: 201, body: "raw", query: ["name"] },
    summary: "Attach a file: the raw bytes are the body, Content-Type is the media type, no base64, no multipart",
    params: z.strictObject({ session_id: Id, name: str.min(1).meta({ description: "The file name (query)" }) }),
    result: FileView,
    errors: ["files_not_configured", "file_unsupported", "file_too_large", "file_limit_reached", "session_not_found", "session_forbidden"],
    scope: Scope.FilesWrite,
    host: "attach",
    hostStatus: "EXISTS",
    idempotent: false,
  }),
  defineMethod({
    method: "files.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/sessions/{session_id}/files`, status: 200 },
    summary: "The live files of a session, oldest first",
    params: z.strictObject({ session_id: Id }),
    result: page(FileView),
    errors: [],
    scope: Scope.FilesRead,
    host: "listFiles",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
  defineMethod({
    method: "files.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/files/{file_id}`, status: 200 },
    summary: "A file with its ingest state",
    params: z.strictObject({ file_id: Id }),
    result: FileView,
    errors: ["file_not_found"],
    scope: Scope.FilesRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "files.read",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/files/{file_id}/content`, status: 200, response: "binary", headers: ["Range"] },
    summary: "Download the bytes (200, or 206 for a Range request)",
    params: z.strictObject({ file_id: Id }),
    result: bytes,
    errors: ["file_not_found", "range_not_satisfiable", "files_not_configured"],
    scope: Scope.FilesRead,
    host: "readFile",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
  defineMethod({
    method: "files.delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/files/{file_id}`, status: 200 },
    summary: "Mark a file deleted and remove its units and vectors",
    params: z.strictObject({ file_id: Id }),
    result: z.object({ deleted: z.literal(true) }),
    errors: ["file_not_found", "session_forbidden"],
    scope: Scope.FilesWrite,
    host: "deleteFile",
    hostStatus: "EXISTS",
    idempotent: false,
  }),
  defineMethod({
    method: "files.units.read",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/files/{file_id}/units`, status: 200 },
    summary: "The extracted units (pages, slides, sheets) of a file, bounded by count and characters",
    params: z.strictObject({
      file_id: Id,
      from: z.number().int().min(0).optional().meta({ description: "First unit index, inclusive" }),
      to: z.number().int().min(0).optional().meta({ description: "Last unit index, inclusive" }),
      cursor: cursorParam,
      limit: limitParam(1, 100, 20),
      max_chars: z.number().int().min(200).max(100000).default(20000),
    }),
    result: z.object({
      session_id: Id,
      file: FileBrief,
      units: z.array(FileUnit),
      notice: str.optional(),
      next_cursor: str.nullable(),
      truncated: z.boolean(),
      chars: Count,
      max_chars: Count,
    }),
    errors: ["file_not_found", "invalid_input", "invalid_cursor"],
    scope: Scope.FilesRead,
    host: "readHistory",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
]);
