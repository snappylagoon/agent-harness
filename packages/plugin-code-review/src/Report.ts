import { FindingState, ItemState, SEVERITY_ORDER } from "./Names";

export interface ReportFinding {
  readonly path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly severity: string;
  readonly category: string;
  readonly state: FindingState;
  readonly content: string;
  readonly suggestion_code?: string;
}

export interface ReportItem {
  readonly path: string;
  readonly state: ItemState;
  readonly failure_class?: string;
}

export interface ReportInput {
  readonly title: string;
  readonly state: string;
  readonly items: readonly ReportItem[];
  readonly findings: readonly ReportFinding[];
}

/** A finding is shown unless a person or the filter set it aside. */
const SHOWN: ReadonlySet<FindingState> = new Set([FindingState.Pending, FindingState.Confirmed, FindingState.Applied]);

const rank = (severity: string): number => {
  const i = SEVERITY_ORDER.indexOf(severity as (typeof SEVERITY_ORDER)[number]);
  return i < 0 ? SEVERITY_ORDER.length : i;
};

const where = (f: ReportFinding): string => (f.start_line > 0 ? `${f.path}:${f.start_line}${f.end_line > f.start_line ? `-${f.end_line}` : ""}` : f.path);

/**
 * The review as Markdown: a coverage line, then the findings most serious first. A finding with lines 0 and 0 goes under
 * "File level" because its place could not be found (the host must not pretend it knows the line). Dismissed, false-positive and
 * removed findings are counted, not listed.
 */
export function renderReport(input: ReportInput): string {
  const count = (state: ItemState): number => input.items.filter((i) => i.state === state).length;
  const selected = input.items.length - count(ItemState.Excluded);
  const shown = input.findings.filter((f) => SHOWN.has(f.state));
  const aside = input.findings.length - shown.length;
  const out = [`# ${input.title}`, "", `State: ${input.state}. Coverage: ${count(ItemState.Completed) + count(ItemState.Reused)} of ${selected} files reviewed, ${count(ItemState.Failed)} failed, ${count(ItemState.Excluded)} excluded.`];
  const failed = input.items.filter((i) => i.state === ItemState.Failed);
  if (failed.length > 0) out.push("", "Failed files: " + failed.map((i) => `${i.path} (${i.failure_class ?? "unknown"})`).join(", "));
  const sorted = [...shown].sort((a, b) => rank(a.severity) - rank(b.severity) || a.path.localeCompare(b.path) || a.start_line - b.start_line);
  const entry = (f: ReportFinding): string[] => {
    const lines = [`- **${f.severity}** ${f.category} at \`${where(f)}\`: ${f.content}`];
    if (f.suggestion_code !== undefined && f.suggestion_code !== "") lines.push("  ```", ...f.suggestion_code.split("\n").map((l) => `  ${l}`), "  ```");
    return lines;
  };
  const placed = sorted.filter((f) => f.start_line > 0);
  const fileLevel = sorted.filter((f) => f.start_line <= 0);
  out.push("", `## Findings (${shown.length})`);
  if (shown.length === 0) out.push("", "No findings.");
  for (const f of placed) out.push(...entry(f));
  if (fileLevel.length > 0) {
    out.push("", "### File level", "", "These findings could not be placed on a line.");
    for (const f of fileLevel) out.push(...entry(f));
  }
  if (aside > 0) out.push("", `${aside} finding${aside === 1 ? "" : "s"} set aside (dismissed, false positive or removed).`);
  return out.join("\n") + "\n";
}
