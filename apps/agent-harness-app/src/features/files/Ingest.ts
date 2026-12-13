import type { MethodResult } from "@agent-harness/client-sdk";
import { assertNever } from "@agent-harness/client-sdk";

// The ingest state of a file, one row per wire value (`FileIngestState` of the protocol): the label, the Badge tone, whether it will
// change by itself and the sentence the file page shows. The table is typed by the wire union, so a seventh value fails to compile.

export type IngestState = MethodResult<"files.get">["ingestState"];

export type BadgeTone = "default" | "secondary" | "outline" | "destructive";

export type IngestRow = { readonly label: string; readonly tone: BadgeTone; readonly settled: boolean };

const ROWS: Readonly<Record<IngestState, IngestRow>> = {
  pending: { label: "waiting to be read", tone: "outline", settled: false },
  extracting: { label: "being read", tone: "secondary", settled: false },
  ready: { label: "ready", tone: "default", settled: true },
  failed: { label: "could not be read", tone: "destructive", settled: true },
  unsupported: { label: "type not supported", tone: "destructive", settled: true },
  skipped: { label: "skipped", tone: "outline", settled: true },
};

export const ingestOf = (state: IngestState): IngestRow => ROWS[state];

/** What the file page says under the header; empty for a file that is ready (its parts are shown instead). */
export function ingestSentence(state: IngestState, error: string | null): string {
  switch (state) {
    case "pending":
    case "extracting":
      return "The file is still being read.";
    case "ready":
      return "";
    case "failed":
    case "unsupported":
      return `This file has no text to show (${error ?? state}).`;
    case "skipped":
      return "This file was skipped: it has no text to show.";
    default:
      return assertNever(state, "ingest state");
  }
}
