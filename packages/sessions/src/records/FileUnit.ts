import { z } from "zod";
import { newId } from "@agent-harness/core";
import type { Init } from "./Init";

/** What a unit of a document is (the extractor port's `FileUnitKind`, spelled once for the record). */
export const FileUnitKind = {
  Page: "page",
  Slide: "slide",
  Sheet: "sheet",
  Section: "section",
  Text: "text",
} as const;
export type FileUnitKind = (typeof FileUnitKind)[keyof typeof FileUnitKind];

/**
 * One text unit of an extracted file (a page, a slide, a sheet, a section): derived data, made by the extraction job
 * (docs/FILES.md, "Ingestion"). It goes with its file (deleted, purged), with its session, and when the file is extracted again.
 * `unitIndex` is the position in the document from 0; `extractor` and its version say who made it.
 */
export const SessionFileUnitSchema = z.object({
  /** From `newId`; the owner id of the unit's vectors. */
  id: z.string().min(1),
  tenant: z.string().min(1),
  sessionId: z.string().min(1),
  fileId: z.string().min(1),
  unitIndex: z.number().int().nonnegative(),
  kind: z.enum([FileUnitKind.Page, FileUnitKind.Slide, FileUnitKind.Sheet, FileUnitKind.Section, FileUnitKind.Text]),
  /** What a reader calls it: `page 12`, `slide 3: Title`. */
  label: z.string(),
  text: z.string(),
  /** `text.length`, stored so a read can cap without loading the text. */
  chars: z.number().int().nonnegative(),
  extractor: z.string().min(1),
  extractorVersion: z.string().min(1),
  /** Null until stored: the repository sets it. */
  createdAt: z.date().nullable(),
});
export type SessionFileUnit = z.infer<typeof SessionFileUnitSchema>;

export function newSessionFileUnit(
  init: Init<SessionFileUnit, "tenant" | "sessionId" | "fileId" | "unitIndex" | "kind" | "label" | "text" | "extractor" | "extractorVersion">,
): SessionFileUnit {
  return { id: newId(), chars: init.text.length, createdAt: null, ...init };
}
