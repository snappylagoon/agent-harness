import { assertNever, cutWithin } from "@agent-harness/plugin-sdk";
import { HunkLineType, parseHunks } from "./Anchor";
import { renderReport, type ReportFinding, type ReportItem } from "./Report";
import { BlockingReason, CommitStatusState, FindingState, GateState, SEVERITY_ORDER } from "./Names";

export const MAX_POSTED = 50;
export const STATUS_DESCRIPTION_MAX = 140;

export const MarkerKind = { Finding: "finding", Summary: "summary" } as const;
export type MarkerKind = (typeof MarkerKind)[keyof typeof MarkerKind];

export const SummaryReason = {
  PlacementFailed: "placement_failed",
  BelowFloor: "below_floor",
  OverCap: "over_cap",
  NotShown: "not_shown",
} as const;
export type SummaryReason = (typeof SummaryReason)[keyof typeof SummaryReason];

export const SummaryAction = { Create: "create", Update: "update", Skip: "skip" } as const;
export type SummaryAction = (typeof SummaryAction)[keyof typeof SummaryAction];

export const MARKER_PREFIX = "<!-- code-review:";
const MARKER_SUFFIX = " -->";
const ID_PATTERN = "[A-Za-z0-9_-]{1,64}";
const MARKER_RE = new RegExp(`<!-- code-review:(${MarkerKind.Finding}|${MarkerKind.Summary}):(${ID_PATTERN}) -->`, "g");

const marker = (kind: MarkerKind, id: string): string => `${MARKER_PREFIX}${kind}:${id}${MARKER_SUFFIX}`;
export const idMarker = (findingId: string): string => marker(MarkerKind.Finding, findingId);
export const summaryMarker = (reviewId: string): string => marker(MarkerKind.Summary, reviewId);

export function parseMarker(body: string): { readonly kind: MarkerKind; readonly id: string } | null {
  const found = [...body.matchAll(MARKER_RE)];
  if (found.length !== 1) return null;
  const [, kind, id] = found[0]!;
  return { kind: kind as MarkerKind, id: id! };
}

export function sanitise(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replaceAll("<!--", "")
    .replace(/(^|[^\w`@])@([A-Za-z0-9][\w-]*(?:\/[\w-]+)?)/g, "$1`@$2`");
}

export interface PostFinding {
  readonly id: string;
  readonly path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly severity: string;
  readonly category: string;
  readonly state: FindingState;
  readonly content: string;
  readonly suggestion_code?: string;
}

export interface ExistingComment {
  readonly id: string;
  readonly body: string;
  readonly path?: string;
  readonly line?: number;
  readonly authoredByPlugin: boolean;
}

export interface PlannedComment {
  readonly findingId: string;
  readonly path: string;
  readonly line: number;
  readonly startLine?: number;
  readonly body: string;
}
export interface PlannedUpdate extends PlannedComment {
  readonly commentId: string;
}
export interface SummaryEntry {
  readonly finding: PostFinding;
  readonly reason: SummaryReason;
}
export interface PostingPlan {
  readonly create: readonly PlannedComment[];
  readonly update: readonly PlannedUpdate[];
  readonly skip: readonly PlannedUpdate[];
  readonly toSummary: readonly SummaryEntry[];
}
export interface PostingOptions {
  readonly maxInline: number;
  readonly severityFloor: string;
}

const SHOWN: ReadonlySet<FindingState> = new Set([FindingState.Pending, FindingState.Confirmed, FindingState.Applied]);

const rank = (severity: string): number => {
  const i = SEVERITY_ORDER.indexOf(severity as (typeof SEVERITY_ORDER)[number]);
  return i < 0 ? SEVERITY_ORDER.length : i;
};

function ownFindingId(c: ExistingComment): string | null {
  if (!c.authoredByPlugin) return null;
  const m = parseMarker(c.body);
  return m !== null && m.kind === MarkerKind.Finding ? m.id : null;
}

export function renderComment(f: PostFinding): string {
  const parts = [`**${sanitise(f.severity)}** ${sanitise(f.category)}`, "", sanitise(f.content)];
  if (f.suggestion_code !== undefined && f.suggestion_code !== "") parts.push("", "````suggestion", f.suggestion_code.replace(/<!--[\s\S]*?-->/g, "").replaceAll("<!--", ""), "````");
  parts.push("", idMarker(f.id));
  return parts.join("\n");
}

function placeable(f: PostFinding, diffs: ReadonlyMap<string, string> | Readonly<Record<string, string>>): boolean {
  if (f.start_line <= 0) return false;
  const diff = diffs instanceof Map ? diffs.get(f.path) : (diffs as Readonly<Record<string, string>>)[f.path];
  if (diff === undefined) return false;
  const onNew = new Set(parseHunks(diff).filter((l) => l.type !== HunkLineType.Deleted).map((l) => l.newLine));
  const end = Math.max(f.end_line, f.start_line);
  for (let n = f.start_line; n <= end; n++) if (!onNew.has(n)) return false;
  return true;
}

export function planPosting(findings: readonly PostFinding[], existing: readonly ExistingComment[], diffs: ReadonlyMap<string, string> | Readonly<Record<string, string>>, options: PostingOptions): PostingPlan {
  const own = new Map<string, ExistingComment>();
  for (const c of existing) {
    const id = ownFindingId(c);
    if (id !== null && !own.has(id)) own.set(id, c);
  }
  const create: PlannedComment[] = [];
  const update: PlannedUpdate[] = [];
  const skip: PlannedUpdate[] = [];
  const toSummary: SummaryEntry[] = [];
  const floor = rank(options.severityFloor);
  const cap = Math.max(0, Math.min(options.maxInline, MAX_POSTED));
  let posted = 0;
  const sorted = [...findings].sort((a, b) => rank(a.severity) - rank(b.severity) || a.path.localeCompare(b.path) || a.start_line - b.start_line);
  for (const f of sorted) {
    if (!SHOWN.has(f.state)) toSummary.push({ finding: f, reason: SummaryReason.NotShown });
    else if (rank(f.severity) > floor) toSummary.push({ finding: f, reason: SummaryReason.BelowFloor });
    else if (!placeable(f, diffs)) toSummary.push({ finding: f, reason: SummaryReason.PlacementFailed });
    else if (posted >= cap) toSummary.push({ finding: f, reason: SummaryReason.OverCap });
    else {
      posted++;
      const body = renderComment(f);
      const end = Math.max(f.end_line, f.start_line);
      const planned: PlannedComment = { findingId: f.id, path: f.path, line: end, ...(end > f.start_line ? { startLine: f.start_line } : {}), body };
      const prior = own.get(f.id);
      if (prior === undefined) create.push(planned);
      else if (prior.body === body) skip.push({ ...planned, commentId: prior.id });
      else update.push({ ...planned, commentId: prior.id });
    }
  }
  return { create, update, skip, toSummary };
}

export const plannedOf = (plan: PostingPlan): PlannedComment[] => [...plan.create, ...plan.update, ...plan.skip];

export interface SummaryReview {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly items: readonly ReportItem[];
}
export interface GateView {
  readonly state: GateState;
  readonly blocking: readonly { readonly reason: BlockingReason; readonly detail?: string }[];
  readonly headSha?: string;
  readonly waivedBy?: string;
  readonly waiverReason?: string;
}

const REASON_TEXT: Record<SummaryReason, string> = {
  [SummaryReason.PlacementFailed]: "no line in the diff",
  [SummaryReason.BelowFloor]: "below the severity floor",
  [SummaryReason.OverCap]: "over the comment cap",
  [SummaryReason.NotShown]: "set aside",
};

export function stickySummary(review: SummaryReview, gate: GateView, findings: readonly ReportFinding[], overflow: readonly SummaryEntry[] = []): { readonly body: string; readonly marker: string } {
  const m = summaryMarker(review.id);
  const out = [m, "", `Gate: ${gate.state}. Blocking reasons: ${gate.blocking.length}.${gate.headSha !== undefined ? ` Head: ${sanitise(gate.headSha)}.` : ""}`];
  for (const b of gate.blocking) out.push(`- ${b.reason}${b.detail !== undefined ? `: ${sanitise(b.detail)}` : ""}`);
  if (gate.state === GateState.Waived) out.push(`Waived by ${sanitise(gate.waivedBy ?? "unknown")}: ${sanitise(gate.waiverReason ?? "")}`);
  out.push("", sanitise(renderReport({ title: review.title, state: review.state, items: review.items, findings })).trimEnd());
  const listed = overflow.filter((e) => e.reason !== SummaryReason.NotShown);
  if (listed.length > 0) {
    out.push("", `## Not posted inline (${listed.length})`, "");
    for (const e of listed) {
      const f = e.finding;
      out.push(`- **${sanitise(f.severity)}** ${sanitise(f.category)} at \`${sanitise(f.path)}${f.start_line > 0 ? `:${f.start_line}` : ""}\` (${REASON_TEXT[e.reason]}): ${sanitise(f.content)}`);
    }
  }
  return { body: out.join("\n") + "\n", marker: m };
}

export type SummaryPlan =
  | { readonly action: typeof SummaryAction.Create }
  | { readonly action: typeof SummaryAction.Update; readonly commentId: string }
  | { readonly action: typeof SummaryAction.Skip };

export function planSummary(existing: readonly ExistingComment[], body: string): SummaryPlan {
  const want = parseMarker(body);
  const prior = existing.find((c) => {
    if (!c.authoredByPlugin || want === null || want.kind !== MarkerKind.Summary) return false;
    const m = parseMarker(c.body);
    return m !== null && m.kind === MarkerKind.Summary && m.id === want.id;
  });
  if (prior === undefined) return { action: SummaryAction.Create };
  return prior.body === body ? { action: SummaryAction.Skip } : { action: SummaryAction.Update, commentId: prior.id };
}

export interface VerifyResult {
  readonly ok: boolean;
  readonly missing: string[];
  readonly altered: string[];
}

export function verifyPosted(planned: readonly PlannedComment[], readBack: readonly ExistingComment[]): VerifyResult {
  const own = new Map<string, ExistingComment>();
  for (const c of readBack) {
    const id = ownFindingId(c);
    if (id !== null && !own.has(id)) own.set(id, c);
  }
  const missing: string[] = [];
  const altered: string[] = [];
  for (const p of planned) {
    const c = own.get(p.findingId);
    if (c === undefined) missing.push(p.findingId);
    else if (c.body !== p.body || c.path !== p.path || c.line !== p.line) altered.push(p.findingId);
  }
  return { ok: missing.length === 0 && altered.length === 0, missing, altered };
}

export interface CommitStatusPayload {
  readonly state: CommitStatusState;
  readonly description: string;
  readonly context: string;
  readonly target_url?: string;
}

const clip = (text: string, max: number): string => cutWithin(text.replace(/\s+/g, " ").trim(), max, "\u2026");

export function commitStatusPayload(gate: GateView, context: string, targetUrl?: string): CommitStatusPayload {
  const n = gate.blocking.length;
  let state: CommitStatusState;
  let description: string;
  switch (gate.state) {
    case GateState.Passed:
      state = CommitStatusState.Success;
      description = "Review passed";
      break;
    case GateState.Waived:
      state = CommitStatusState.Success;
      description = `Review waived by ${gate.waivedBy ?? "a member"}${gate.waiverReason !== undefined ? `: ${gate.waiverReason}` : ""}`;
      break;
    case GateState.Blocked:
      state = CommitStatusState.Failure;
      description = `Review blocked: ${n} blocking reason${n === 1 ? "" : "s"}`;
      break;
    case GateState.Error:
      state = CommitStatusState.Error;
      description = "Review gate could not decide";
      break;
    case GateState.Pending:
    case GateState.Evaluating:
      state = CommitStatusState.Pending;
      description = "Review in progress";
      break;
    default:
      return assertNever(gate.state, "gate state");
  }
  return { state, description: clip(description, STATUS_DESCRIPTION_MAX), context, ...(targetUrl !== undefined && targetUrl !== "" ? { target_url: targetUrl } : {}) };
}

export interface ReviewCommentPort {
  list(): Promise<readonly ExistingComment[]>;
  create(comment: PlannedComment): Promise<void>;
  update(commentId: string, body: string): Promise<void>;
}
export interface CommitStatusPort {
  set(sha: string, payload: CommitStatusPayload): Promise<void>;
}
