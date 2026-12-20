import { z } from "zod";
import { newId } from "@agent-harness/core";
import type { Init } from "./Init";

export const FileUnitKind = {
  Page: "page",
  Slide: "slide",
  Sheet: "sheet",
  Section: "section",
  Text: "text",
} as const;
export type FileUnitKind = (typeof FileUnitKind)[keyof typeof FileUnitKind];

export const SessionFileUnitSchema = z.object({
  id: z.string().min(1),
  tenant: z.string().min(1),
  sessionId: z.string().min(1),
  fileId: z.string().min(1),
  unitIndex: z.number().int().nonnegative(),
  kind: z.enum([FileUnitKind.Page, FileUnitKind.Slide, FileUnitKind.Sheet, FileUnitKind.Section, FileUnitKind.Text]),
  label: z.string(),
  text: z.string(),
  chars: z.number().int().nonnegative(),
  extractor: z.string().min(1),
  extractorVersion: z.string().min(1),
  createdAt: z.date().nullable(),
});
export type SessionFileUnit = z.infer<typeof SessionFileUnitSchema>;

export function newSessionFileUnit(
  init: Init<SessionFileUnit, "tenant" | "sessionId" | "fileId" | "unitIndex" | "kind" | "label" | "text" | "extractor" | "extractorVersion">,
): SessionFileUnit {
  return { id: newId(), chars: init.text.length, createdAt: null, ...init };
}
