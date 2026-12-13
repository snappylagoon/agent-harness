import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";
import type { UploadBody } from "@agent-harness/client-sdk";

import type { DemoContext } from "./Context";
import { compile, snippet } from "./Match";
import type { Query } from "./Match";
import { HISTORY_SOURCE_LIST, HistoryHitKind, HistorySource, SearchMode, isSemanticMode } from "../lib/Wire";

// Attachments and history search in the demo world. A file is "extracted" by reading its bytes as text: a form feed ends a page, a slide
// deck or a spreadsheet gives one unit per blank-line block, anything else is cut into sections. Ingest takes a moment (`pending`,
// `extracting`, then `ready`) so the list shows each state; a name with "broken" fails, an image or an archive is unsupported.

export const DEMO_MAX_FILE_BYTES = 1_048_576;

type Unit = { unitIndex: number; kind: string; label: string; text: string; truncated: boolean };
type DemoFile = { view: Record<string, unknown> & { id: string; sessionId: string; ingestState: string; unitCount: number }; units: Unit[]; bytes: Uint8Array; deleted: boolean };

const fnv = (bytes: Uint8Array): string => {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(64, "0");
};

export async function readBytes(body: UploadBody | undefined): Promise<Uint8Array> {
  if (body === undefined) {
    return new Uint8Array();
  }
  if (typeof body === "string") {
    return new TextEncoder().encode(body);
  }
  if (body instanceof Uint8Array) {
    return body;
  }
  if (body instanceof ArrayBuffer) {
    return new Uint8Array(body);
  }
  return new Uint8Array(await new Response(body as Blob).arrayBuffer());
}

/** The units a document reads as: exported for the tests. */
export function extractUnits(name: string, mediaType: string, text: string): Unit[] {
  const deck = /presentation|\.pptx?$/i.test(`${mediaType} ${name}`);
  const sheet = /spreadsheet|csv|\.xlsx?$/i.test(`${mediaType} ${name}`);
  const paged = text.includes("\f");
  const pieces = paged ? text.split("\f") : text.split(/\n\s*\n/);
  const kind = deck ? "slide" : paged ? "page" : sheet ? "sheet" : "section";
  const labelWord = kind === "page" ? "Page" : kind === "slide" ? "Slide" : kind === "sheet" ? "Sheet" : "Section";
  return pieces
    .map((piece) => piece.trim())
    .filter((piece) => piece !== "")
    .map((piece, index) => ({
      unitIndex: index,
      kind,
      label: `${labelWord} ${index + 1}`,
      text: piece.length > 4000 ? piece.slice(0, 4000) : piece,
      truncated: piece.length > 4000,
    }));
}

export type DemoFiles = {
  readonly script: Script;
  /** The documents a history search covers: every unit of a ready, live file of the session. */
  unitsOf(sessionId: string): { fileId: string; fileName: string; unit: Unit }[];
  /** How many live files are in each ingest state, for the host report. */
  states(): Record<string, number>;
};

export function createFiles(context: DemoContext): DemoFiles {
  const files = new Map<string, DemoFile>();

  const live = (sessionId: string): DemoFile[] => [...files.values()].filter((file) => file.view.sessionId === sessionId && !file.deleted);
  const fileOf = (id: string): DemoFile => {
    const file = files.get(id);
    if (file === undefined || file.deleted) {
      throw fail("file_not_found", `No file ${id}`);
    }
    return file;
  };

  const settle = (file: DemoFile, text: string): void => {
    const step = Math.max(context.delayMs, 5);
    setTimeout(() => {
      if (file.view.ingestState === "pending") {
        file.view.ingestState = "extracting";
      }
    }, step);
    setTimeout(() => {
      if (file.deleted || file.view.ingestState !== "extracting") {
        return;
      }
      const name = String(file.view.name);
      if (/broken/i.test(name)) {
        file.view.ingestState = "failed";
        file.view.ingestError = "screen_failed";
      } else {
        file.units = extractUnits(name, String(file.view.mediaType), text);
        file.view.ingestState = "ready";
        file.view.unitCount = file.units.length;
        file.view.ingestedAt = context.now();
        file.view.extractor = "demo-text";
        file.view.extractorVersion = "1";
      }
      file.view.ingestAttempts = 1;
    }, step * 3);
  };

  const script: Script = {
    "files.attach": async (params, request) => {
      context.sessionOf(params.sessionId);
      if (live(params.sessionId).length >= 20) {
        throw fail("file_limit_reached", "A session holds at most 20 files");
      }
      const bytes = await readBytes(request.body);
      if (bytes.byteLength > DEMO_MAX_FILE_BYTES) {
        throw fail("file_too_large", `At most ${DEMO_MAX_FILE_BYTES} bytes`);
      }
      const mediaType = request.contentType ?? "application/octet-stream";
      const unsupported = /^(image|video|audio)\//.test(mediaType) || /\.(zip|exe)$/i.test(params.name);
      const id = context.nextId("file");
      const file: DemoFile = {
        view: {
          id,
          sessionId: params.sessionId,
          messageId: null,
          name: params.name,
          mediaType,
          bytes: bytes.byteLength,
          sha256: fnv(bytes),
          createdBy: "demo-user",
          createdAt: context.now(),
          ingestState: unsupported ? "unsupported" : "pending",
          ingestAttempts: 0,
          ingestError: unsupported ? "unsupported_type" : null,
          ingestedAt: null,
          extractor: null,
          extractorVersion: null,
          unitCount: 0,
        },
        units: [],
        bytes,
        deleted: false,
      };
      files.set(id, file);
      if (!unsupported) {
        settle(file, new TextDecoder().decode(bytes));
      }
      return { ...file.view };
    },
    "files.list": (params) => {
      context.sessionOf(params.sessionId);
      return { items: live(params.sessionId).map((file) => ({ ...file.view })), nextCursor: null };
    },
    "files.get": (params) => ({ ...fileOf(params.fileId).view }),
    "files.read": (params) => {
      const file = fileOf(params.fileId);
      return { body: file.bytes, contentType: String(file.view.mediaType), status: 200 };
    },
    "files.delete": (params) => {
      fileOf(params.fileId).deleted = true;
      return { deleted: true };
    },
    "files.units.read": (params) => {
      const file = fileOf(params.fileId);
      const from = params.from ?? 0;
      const to = params.to ?? Number.MAX_SAFE_INTEGER;
      const units = file.units.filter((unit) => unit.unitIndex >= from && unit.unitIndex <= to).slice(0, params.limit ?? 20);
      const chars = units.reduce((sum, unit) => sum + unit.text.length, 0);
      return {
        sessionId: file.view.sessionId,
        file: { fileId: file.view.id, name: file.view.name, mediaType: file.view.mediaType, ingestState: file.view.ingestState, ingestError: file.view.ingestError, unitCount: file.view.unitCount },
        units,
        nextCursor: null,
        truncated: false,
        chars,
        maxChars: params.maxChars ?? 20000,
      };
    },
  };

  return {
    script,
    unitsOf: (sessionId) => live(sessionId).filter((file) => file.view.ingestState === "ready").flatMap((file) => file.units.map((unit) => ({ fileId: file.view.id, fileName: String(file.view.name), unit }))),
    states: () => {
      const counts: Record<string, number> = {};
      for (const file of files.values()) {
        if (!file.deleted) {
          counts[file.view.ingestState] = (counts[file.view.ingestState] ?? 0) + 1;
        }
      }
      return counts;
    },
  };
}

type Doc = {
  kind: (typeof HistoryHitKind)[keyof typeof HistoryHitKind];
  sessionId: string;
  turnId: string | null;
  position: number | null;
  edge: "first" | "last" | null;
  fileId: string | null;
  unitIndex: number | null;
  fileName: string | null;
  unitLabel: string | null;
  path: string;
  text: string;
};

/** `history.search` over turn edges, summaries and file units. */
export function createHistorySearch(context: DemoContext, files: DemoFiles): Script {
  return {
    "history.search": (params) => {
      const mode = params.mode ?? SearchMode.hybrid;
      const query: Query = { mode, text: params.query, pattern: params.pattern, glob: params.glob };
      const match = compile(query);
      const sources = new Set<string>(params.sources ?? HISTORY_SOURCE_LIST);
      const exclude = new Set(params.excludeSessionIds ?? []);
      const since = params.since === undefined ? null : Date.parse(params.since);
      const until = params.until === undefined ? null : Date.parse(params.until);
      const docs: Doc[] = [];
      for (const session of context.sessions.values()) {
        if (exclude.has(session.id) || (params.sessionTypes !== undefined && !params.sessionTypes.includes("chat"))) {
          continue;
        }
        const labelsOk = Object.entries(params.labels ?? {}).every(([key, values]) => values.includes(session.labels[key] ?? ""));
        if (!labelsOk) {
          continue;
        }
        const timelines = (params.timeline ?? "active") === "all" ? session.timelines : [session.activeTimelineId];
        for (const timelineId of timelines) {
          for (const turn of context.timelineTurns(session.id, timelineId)) {
            const at = Date.parse(turn.createdAt);
            if ((since !== null && at < since) || (until !== null && at > until)) {
              continue;
            }
            const base = { sessionId: session.id, turnId: turn.id, position: turn.depth, fileId: null, unitIndex: null, fileName: null, unitLabel: null };
            if (sources.has(HistorySource.turnEdges)) {
              if (params.edge !== "last") {
                docs.push({ ...base, kind: HistoryHitKind.edge, edge: "first", path: `sessions/${session.id}/turns/${turn.depth}/first`, text: turn.userText });
              }
              if (params.edge !== "first" && turn.answerText !== "") {
                docs.push({ ...base, kind: HistoryHitKind.edge, edge: "last", path: `sessions/${session.id}/turns/${turn.depth}/last`, text: turn.answerText });
              }
            }
            if (sources.has(HistorySource.turnSummaries) && turn.ended && params.edge === undefined) {
              docs.push({ ...base, kind: HistoryHitKind.turnSummary, edge: null, path: `sessions/${session.id}/turns/${turn.depth}/summary`, text: `The person asked: ${turn.userText} The assistant answered: ${turn.answerText}` });
            }
          }
        }
        if (sources.has(HistorySource.fileUnits) && params.edge === undefined) {
          for (const { fileId, fileName, unit } of files.unitsOf(session.id)) {
            docs.push({ kind: HistoryHitKind.fileUnit, sessionId: session.id, turnId: null, position: null, edge: null, fileId, unitIndex: unit.unitIndex, fileName, unitLabel: unit.label, path: `sessions/${session.id}/files/${fileId}/${unit.unitIndex}`, text: unit.text });
          }
        }
      }
      const semantic = isSemanticMode(mode);
      const hits = docs
        .flatMap((doc) => {
          const relevance = match(doc.text, doc.path);
          return relevance === null ? [] : [{ doc, relevance }];
        })
        .sort((a, b) => b.relevance - a.relevance)
        .slice(0, params.limit ?? 20)
        .map(({ doc, relevance }) => {
          const { text, ...rest } = doc;
          return { ...rest, snippet: snippet(text, query), relevance, semantic };
        });
      return { hits, mode, semantic, truncated: false, bound: null, nextCursor: null };
    },
  };
}
