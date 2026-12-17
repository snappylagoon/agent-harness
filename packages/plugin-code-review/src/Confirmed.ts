import { shown } from "@agent-harness/core";

import { CONFIRMED_CAP } from "./Names";

/** What the next round is told of a finding already filed. */
export interface ConfirmedEntry {
  readonly path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly severity: string;
  readonly category: string;
  readonly content: string;
  readonly existing_code: string;
}

const CODE_CUT = 200;
const CONTENT_CUT = 300;

const flat = (text: string): string => text.replaceAll(/\s+/g, " ").trim();

/**
 * The `<confirmed_findings>` block of ocr (`agent/util.go`): the findings of earlier rounds, code cut to 200 characters and text
 * to 300, with "Do not repeat them." Empty when there are none. At most `CONFIRMED_CAP` entries, the first ones.
 */
export function confirmedBlock(entries: readonly ConfirmedEntry[]): string {
  if (entries.length === 0) return "";
  const lines = entries.slice(0, CONFIRMED_CAP).map((e) => {
    const where = e.start_line > 0 ? `${e.path}:${e.start_line}-${e.end_line}` : e.path;
    const code = e.existing_code.trim() === "" ? "" : ` | code: ${shown(flat(e.existing_code), CODE_CUT)}`;
    return `- ${where} [${e.severity}/${e.category}] ${shown(flat(e.content), CONTENT_CUT)}${code}`;
  });
  return ["<confirmed_findings>", "These findings are already filed. Do not repeat them.", ...lines, "</confirmed_findings>"].join("\n");
}

/** Whether the findings reached the cap, so a further round stops (ocr stops at 30). */
export const reachedCap = (count: number): boolean => count >= CONFIRMED_CAP;
