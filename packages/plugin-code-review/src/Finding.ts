import { createHash } from "node:crypto";

import { snippetLines } from "./Anchor";
import { FindingCategory, FindingSeverity } from "./Names";

/** A finding as a reviewing agent files it (the arguments of `code_comment` in ocr, with the same names). */
export interface FiledFinding {
  readonly path: string;
  readonly content: string;
  readonly existing_code: string;
  readonly category: FindingCategory;
  readonly severity: FindingSeverity;
  readonly suggestion_code?: string;
  readonly start_line?: number;
  readonly end_line?: number;
}

const CATEGORIES: readonly string[] = Object.values(FindingCategory);
const SEVERITIES: readonly string[] = Object.values(FindingSeverity);

export const normaliseCategory = (value: unknown): FindingCategory =>
  typeof value === "string" && CATEGORIES.includes(value.toLowerCase()) ? (value.toLowerCase() as FindingCategory) : FindingCategory.Other;

export const normaliseSeverity = (value: unknown): FindingSeverity =>
  typeof value === "string" && SEVERITIES.includes(value.toLowerCase()) ? (value.toLowerCase() as FindingSeverity) : FindingSeverity.Low;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const line = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined);

/** `\` to `/`, cleaned, no leading slash: the path form the items use. */
export function normalisePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/**
 * Reads one raw finding. A finding with no path or no content is refused (ocr drops it silently; this says why). An unknown
 * category becomes `other` and an unknown severity `low`, as in ocr.
 */
export function parseFiled(raw: unknown): { readonly ok: true; readonly finding: FiledFinding } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "a finding is an object" };
  const r = raw as Record<string, unknown>;
  const path = normalisePath(text(r["path"]));
  if (path === "") return { ok: false, error: "path is required" };
  const content = text(r["content"]).trim();
  if (content === "") return { ok: false, error: "content is required" };
  const suggestion = text(r["suggestion_code"]);
  const start = line(r["start_line"]);
  const end = line(r["end_line"]);
  return {
    ok: true,
    finding: {
      path,
      content,
      existing_code: text(r["existing_code"]),
      category: normaliseCategory(r["category"]),
      severity: normaliseSeverity(r["severity"]),
      ...(suggestion === "" ? {} : { suggestion_code: suggestion }),
      ...(start === undefined ? {} : { start_line: start }),
      ...(end === undefined ? {} : { end_line: end }),
    },
  };
}

/** The identity of a finding for dedupe: path, category and the quoted code without spacing or case. Empty code gives the content instead. */
export function fingerprintOf(path: string, category: FindingCategory, existingCode: string, content: string): string {
  const code = snippetLines(existingCode).join("\n").toLowerCase();
  const basis = code !== "" ? code : content.trim().toLowerCase();
  return createHash("sha256").update(`${path}\0${category}\0${basis}`).digest("hex").slice(0, 16);
}
