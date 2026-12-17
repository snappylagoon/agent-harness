import { createHash } from "node:crypto";

import { AiErrorCode, newShortId, sessionIdOfConversation } from "@agent-harness/core";
import type { PluginCollection, PluginScope } from "@agent-harness/plugin-data";

import { resolveLines } from "./Anchor";
import { confirmedBlock, reachedCap } from "./Confirmed";
import type { ConfirmedEntry } from "./Confirmed";
import { duplicateOf } from "./Dedupe";
import { fingerprintOf, normalisePath, parseFiled } from "./Finding";
import type { FiledFinding } from "./Finding";
import { parseDepth } from "./Depth";
import { CiStatus, GATE_STATUS_CONTEXT, evaluateGate, gateStep, newGate } from "./Gate";
import type { GateContext, GateCounts, GateEventInput, GateFinding, GateMachine, GateVerdict } from "./Gate";
import { CarryAction, carryOver, matchPrior } from "./Memory";
import type { PriorFinding } from "./Memory";
import { BlockingReason, DEFAULT_REVIEW_DEPTH, DoneState, FailureClass, FindingSeverity, FindingVerdict, FindingState, GateEvent, GateState, ItemState, ReviewDepth, ReviewState } from "./Names";
import type { FindingCategory, ReviewMode } from "./Names";
import { MAX_POSTED, commitStatusPayload, planPosting } from "./Post";
import type { CommitStatusPayload, ExistingComment, GateView, PostFinding, PostingPlan } from "./Post";
import { renderReport } from "./Report";
import { NEW_REVIEW, ItemEventKind, ReviewEventKind, eventForTriage, findingStep, itemStep, isFinalReview, reviewStep } from "./Review";
import type { ItemMachine, ItemTally, ReviewMachine } from "./Review";
import { selectFile } from "./Select";
import type { DiffFile, SelectOptions } from "./Select";

/** The three collection handles the store works on. */
export interface Collections {
  readonly reviews: PluginCollection;
  readonly items: PluginCollection;
  readonly findings: PluginCollection;
  readonly gates: PluginCollection;
}

/** A refusal the tool turns into an answer the model reads: it names the field or the state that is wrong. */
export class ReviewRefused extends Error {}

export interface StartInput {
  readonly mode: ReviewMode;
  readonly base: string;
  readonly head: string;
  readonly title: string;
  readonly background: string;
  readonly effort: string;
  /** A `ReviewDepth` word; absent or "" is the default depth, any other word is refused. */
  readonly depth?: string;
  readonly files: readonly (DiffFile & { readonly diff: string })[];
  readonly select: SelectOptions;
}

export interface FileInput {
  readonly reviewId: string;
  readonly findings: readonly unknown[];
  readonly round: number;
}

/** Changed lines above which an incomplete review of the head blocks (the size rule of the gate). */
export const DEFAULT_CHANGED_LINE_CAP = 2000;

const PAGE = 200;
const BATCH = 100;
const RETRIES = 3;

const s = (data: Record<string, unknown>, key: string): string => (typeof data[key] === "string" ? (data[key] as string) : "");
const n = (data: Record<string, unknown>, key: string): number => (typeof data[key] === "number" ? (data[key] as number) : 0);
const idOf = (prefix: string): string => `${prefix}-${newShortId(12)}`;
const pathHash = (path: string): string => createHash("sha256").update(path).digest("hex").slice(0, 10);

const where = (reviewId: string, extra: readonly Record<string, unknown>[] = []) => ({ and: [{ field: "review_id", op: "eq", value: reviewId }, ...extra] });

/** The session id of a tool call: the loop drops the dashes, the scope wants them back. A project scope is named by the caller. */
export function sessionScope(conversationId: string | null): PluginScope | null {
  return conversationId === null ? null : { kind: "session", id: sessionIdOfConversation(conversationId).toLowerCase() };
}

async function all(collection: PluginCollection, scope: PluginScope, filter: unknown) {
  const rows = [];
  let after: string | undefined;
  for (;;) {
    const page = await collection.list({ scopes: [scope], filter, limit: PAGE, ...(after === undefined ? {} : { after }) });
    rows.push(...page.rows);
    if (page.nextCursor === null) return rows;
    after = page.nextCursor;
  }
}

const isConflict = (error: unknown): boolean => typeof error === "object" && error !== null && (error as { code?: unknown }).code === AiErrorCode.VersionConflict;

/** The review's machine as stored: the state word, and the failure class a failed review keeps. */
function machineOf(data: Record<string, unknown>): ReviewMachine {
  const state = s(data, "state");
  if (state === ReviewState.Failed) return { state, failure: (s(data, "failure") || FailureClass.Unknown) as FailureClass };
  if (Object.values(ReviewState).includes(state as ReviewState)) return { state } as ReviewMachine;
  return NEW_REVIEW;
}

const itemMachineOf = (data: Record<string, unknown>): ItemMachine => {
  const state = s(data, "state");
  if (state === ItemState.Failed) return { state, failure: (s(data, "failure_class") || FailureClass.Unknown) as FailureClass };
  return { state } as ItemMachine;
};

function tallyOf(items: readonly { data: Record<string, unknown> }[]): ItemTally {
  let selected = 0;
  let completed = 0;
  let reused = 0;
  let failed = 0;
  let firstFailure: FailureClass = FailureClass.Unknown;
  for (const { data } of items) {
    const state = s(data, "state");
    if (state === ItemState.Excluded) continue;
    selected += 1;
    if (state === ItemState.Completed) completed += 1;
    else if (state === ItemState.Reused) reused += 1;
    else if (state === ItemState.Failed) {
      if (failed === 0) firstFailure = (s(data, "failure_class") || FailureClass.Unknown) as FailureClass;
      failed += 1;
    }
  }
  return { selected, completed, reused, failed, firstFailure };
}

/** Writes the machine back to the review row, retrying when another writer got there first. */
async function applyToReview(c: Collections, scope: PluginScope, reviewId: string, event: Parameters<typeof reviewStep>[1]): Promise<{ machine: ReviewMachine; applied: boolean; reason: string | null }> {
  for (let attempt = 0; ; attempt++) {
    const row = await c.reviews.get(reviewId, [scope]);
    if (row === null) throw new ReviewRefused(`no review ${reviewId} in this scope`);
    const step = reviewStep(machineOf(row.data), event);
    if (!step.applied) return step;
    try {
      await c.reviews.update(reviewId, { state: step.machine.state, failure: step.machine.state === ReviewState.Failed ? step.machine.failure : "" }, { scope, expectedVersion: row.version, merge: true });
      return step;
    } catch (error) {
      if (!isConflict(error) || attempt >= RETRIES) throw error;
    }
  }
}

/** The depth of a start: "" is the default, a word that is not a depth is refused (`parseDepth` alone would turn it into the default). */
function depthOf(raw: string | undefined): ReviewDepth {
  const word = (raw ?? "").trim().toLowerCase();
  if (word === "") return DEFAULT_REVIEW_DEPTH;
  const depth = parseDepth(word);
  if (depth !== word) throw new ReviewRefused(`depth must be one of ${Object.values(ReviewDepth).join(", ")}`);
  return depth;
}

/** Starts a review: the gates decide each file, the items are written, the review moves to running (or skipped). */
export async function startReview(c: Collections, scope: PluginScope, input: StartInput) {
  const depth = depthOf(input.depth);
  const reviewId = idOf("rv");
  const seen = new Set<string>();
  const picked = input.files.flatMap((file) => {
    const path = normalisePath(file.path);
    if (path === "" || seen.has(path)) return [];
    seen.add(path);
    return [{ file, path, decision: selectFile({ ...file, path }, input.select) }];
  });
  await c.reviews.create(
    { state: ReviewState.Selecting, mode: input.mode, base: input.base, head: input.head, title: input.title, background: input.background, effort: input.effort, depth, failure: "", files_selected: 0, files_excluded: 0 },
    { scope, id: reviewId },
  );
  const ops = picked.map(({ file, path, decision }) => ({
    op: "create" as const,
    scope,
    id: `${reviewId}-${pathHash(path)}`,
    data: {
      review_id: reviewId,
      path,
      state: decision.selected ? ItemState.Selected : ItemState.Excluded,
      failure_class: "",
      reason: decision.selected ? "" : decision.reason,
      fingerprint: createHash("sha256").update(`${path}\0${file.diff}`).digest("hex").slice(0, 16),
      diff: decision.selected ? file.diff : "",
    },
  }));
  try {
    for (let i = 0; i < ops.length; i += BATCH) await c.items.batch(ops.slice(i, i + BATCH));
  } catch (error) {
    await applyToReview(c, scope, reviewId, { kind: ReviewEventKind.RunFailed, failure: FailureClass.Unknown });
    throw error;
  }
  const selected = picked.filter((p) => p.decision.selected).length;
  await c.reviews.update(reviewId, { files_selected: selected, files_excluded: picked.length - selected }, { scope, merge: true });
  const step = await applyToReview(c, scope, reviewId, { kind: ReviewEventKind.Selected, selected });
  return {
    review_id: reviewId,
    state: step.machine.state,
    depth,
    selected,
    excluded: picked.filter((p) => !p.decision.selected).map((p) => ({ path: p.path, reason: p.decision.selected ? "" : p.decision.reason })),
  };
}

/** Files findings: anchors each, drops repeats, refuses a path that is not a selected file of the review. */
export async function fileFindings(c: Collections, scope: PluginScope, input: FileInput) {
  const review = await c.reviews.get(input.reviewId, [scope]);
  if (review === null) throw new ReviewRefused(`no review ${input.reviewId} in this scope`);
  if (s(review.data, "state") !== ReviewState.Running) throw new ReviewRefused(`review ${input.reviewId} is ${s(review.data, "state")}: findings are filed only while it is running`);
  const items = await all(c.items, scope, where(input.reviewId));
  const byPath = new Map(items.map((i) => [s(i.data, "path"), i]));
  const known = (await all(c.findings, scope, where(input.reviewId))).map((f) => ({
    path: s(f.data, "path"), category: s(f.data, "category") as FindingCategory, fingerprint: s(f.data, "fingerprint"), start_line: n(f.data, "start_line"), end_line: n(f.data, "end_line"),
  }));
  const accepted: { id: string; raw: Record<string, unknown>; finding: AcceptedFinding }[] = [];
  const duplicates: { index: number; path: string }[] = [];
  const refused: { index: number; error: string }[] = [];
  for (const [index, raw] of input.findings.entries()) {
    const parsed = parseFiled(raw);
    if (!parsed.ok) {
      refused.push({ index, error: parsed.error });
      continue;
    }
    const f = parsed.finding;
    const item = byPath.get(f.path);
    if (item === undefined || s(item.data, "state") === ItemState.Excluded) {
      refused.push({ index, error: `${f.path} is not a reviewed file of this review` });
      continue;
    }
    const anchor = f.start_line !== undefined ? null : resolveLines(f.existing_code, s(item.data, "diff"));
    const start = f.start_line ?? anchor?.start ?? 0;
    const end = f.start_line !== undefined ? (f.end_line ?? f.start_line) : (anchor?.end ?? 0);
    const fingerprint = fingerprintOf(f.path, f.category, f.existing_code, f.content);
    const candidate = { path: f.path, category: f.category, fingerprint, start_line: start, end_line: end };
    if (duplicateOf(candidate, known) !== null) {
      duplicates.push({ index, path: f.path });
      continue;
    }
    known.push(candidate);
    accepted.push({ id: idOf("fd"), raw: raw as Record<string, unknown>, finding: { ...f, start, end, side: anchor?.side ?? "", fingerprint } });
  }
  const revises = matchPrior(
    accepted.map((a) => ({ path: a.finding.path, content: a.finding.content, existing_code: a.finding.existing_code, category: a.finding.category, start_line: a.finding.start, end_line: a.finding.end })),
    (await priorGroups(c, scope, input.reviewId, review.data)).flatMap((g) => g.findings),
  );
  const filed: { id: string; path: string; start_line: number; end_line: number; located: boolean; revises: string }[] = [];
  for (const [index, { id, raw, finding: f }] of accepted.entries()) {
    const extras = extrasOf(raw);
    await c.findings.create(
      {
        review_id: input.reviewId, path: f.path, state: FindingState.Pending, severity: f.severity, category: f.category, start_line: f.start, end_line: f.end,
        side: f.side, content: f.content, existing_code: f.existing_code, suggestion_code: f.suggestion_code ?? "", fingerprint: f.fingerprint, round: input.round, note: "",
        ...extras, revises: revises[index] ?? "",
      },
      { scope, id },
    );
    filed.push({ id, path: f.path, start_line: f.start, end_line: f.end, located: f.start > 0, revises: revises[index] ?? "" });
  }
  return { filed, duplicates, refused, total: known.length, cap_reached: reachedCap(known.length) };
}

type AcceptedFinding = FiledFinding & { readonly start: number; readonly end: number; readonly side: string; readonly fingerprint: string };

/** The fields of a filed finding that `parseFiled` does not read: the model may add a block, so `blocking` is true or false and false never removes one. */
function extrasOf(raw: Record<string, unknown>) {
  const verdict = typeof raw["verdict"] === "string" && (Object.values(FindingVerdict) as string[]).includes(raw["verdict"]) ? (raw["verdict"] as FindingVerdict) : "";
  const blocking = raw["blocking"] === true;
  const reason = typeof raw["blocking_reason"] === "string" && (Object.values(BlockingReason) as string[]).includes(raw["blocking_reason"]) ? (raw["blocking_reason"] as BlockingReason) : "";
  return {
    pre_existing: raw["pre_existing"] === true,
    failure_scenario: typeof raw["failure_scenario"] === "string" ? raw["failure_scenario"].trim() : "",
    verdict,
    blocking,
    blocking_reason: blocking ? (reason || BlockingReason.Finding) : "",
  };
}

/** One earlier review of the same pull request (same scope, same non-empty base) with its findings as the memory sees them. */
interface PriorGroup {
  readonly reviewId: string;
  readonly head: string;
  readonly findings: readonly PriorFinding[];
}

async function priorGroups(c: Collections, scope: PluginScope, reviewId: string, review: Record<string, unknown>): Promise<PriorGroup[]> {
  const base = s(review, "base");
  if (base === "") return [];
  const others = (await all(c.reviews, scope, undefined)).filter((r) => r.id !== reviewId && s(r.data, "base") === base);
  const groups: PriorGroup[] = [];
  for (const other of others) {
    const rows = await all(c.findings, scope, where(other.id));
    groups.push({
      reviewId: other.id,
      head: s(other.data, "head"),
      findings: rows.map((f) => ({
        id: f.id, path: s(f.data, "path"), category: s(f.data, "category") as FindingCategory, fingerprint: s(f.data, "fingerprint"), content: s(f.data, "content"),
        existing_code: s(f.data, "existing_code"), start_line: n(f.data, "start_line"), end_line: n(f.data, "end_line"), state: s(f.data, "state") as FindingState,
        severity: s(f.data, "severity") as FindingSeverity,
      })),
    });
  }
  return groups;
}

/** Settles one file (`task_done` of ocr): DONE completes it, FAILED fails it with a class. Then the review's state follows the tally. */
export async function doneItem(c: Collections, scope: PluginScope, reviewId: string, path: string, state: DoneState, failure: FailureClass, reason: string) {
  const clean = normalisePath(path);
  const rows = await all(c.items, scope, where(reviewId, [{ field: "path", op: "eq", value: clean }]));
  const row = rows[0];
  if (row === undefined) throw new ReviewRefused(`${clean} is not a file of review ${reviewId}`);
  const step = itemStep(itemMachineOf(row.data), state === DoneState.Done ? { kind: ItemEventKind.Complete } : { kind: ItemEventKind.Fail, failure });
  if (step.applied) {
    await c.items.update(row.id, { state: step.machine.state, failure_class: step.machine.state === ItemState.Failed ? step.machine.failure : "", reason }, { scope, merge: true });
  }
  const tally = tallyOf(await all(c.items, scope, where(reviewId)));
  const review = await applyToReview(c, scope, reviewId, { kind: ReviewEventKind.ItemSettled, tally });
  return { path: clean, item: step.machine.state, item_applied: step.applied, item_note: step.reason, review: review.machine.state, ...tally };
}

/** Closes the review: every file still open fails with `failure` (a sweep), then the terminal state follows. */
export async function finishReview(c: Collections, scope: PluginScope, reviewId: string, failure: FailureClass) {
  const items = await all(c.items, scope, where(reviewId, [{ field: "state", op: "eq", value: ItemState.Selected }]));
  for (const item of items) await c.items.update(item.id, { state: ItemState.Failed, failure_class: failure, reason: "open when the review finished" }, { scope, merge: true });
  const tally = tallyOf(await all(c.items, scope, where(reviewId)));
  const step = await applyToReview(c, scope, reviewId, { kind: ReviewEventKind.ItemSettled, tally });
  const carried = await carryOverFindings(c, scope, reviewId);
  return { review: step.machine.state, swept: items.length, ...tally, carry_over: carried };
}

/**
 * Applies the memory of earlier reviews of the same pull request (`Memory.carryOver`): an earlier finding that was not found again
 * in a complete review of a new head is resolved (removed); one found again that a person had already dismissed is dismissed here
 * too. Nothing resolves while the review is incomplete, the head is unchanged or a cap cut the run.
 */
export async function carryOverFindings(c: Collections, scope: PluginScope, reviewId: string) {
  const review = await c.reviews.get(reviewId, [scope]);
  if (review === null) throw new ReviewRefused(`no review ${reviewId} in this scope`);
  const current = await all(c.findings, scope, where(reviewId));
  const refound = new Set(current.map((f) => s(f.data, "revises")).filter((id) => id !== ""));
  const complete = s(review.data, "state") === ReviewState.Complete;
  const capped = reachedCap(current.length);
  const byRevises = new Map(current.filter((f) => s(f.data, "revises") !== "").map((f) => [s(f.data, "revises"), f]));
  let resolved = 0;
  let suppressed = 0;
  for (const group of await priorGroups(c, scope, reviewId, review.data)) {
    for (const carried of carryOver(group.findings, { refound }, complete, group.head !== s(review.data, "head"), capped)) {
      if (carried.action === CarryAction.Resolve) {
        await c.findings.update(carried.id, { state: carried.next, note: carried.reason }, { scope, merge: true });
        resolved += 1;
      } else if (carried.action === CarryAction.Suppress) {
        const again = byRevises.get(carried.id);
        const event = eventForTriage(carried.next);
        const step = again === undefined || event === null ? null : findingStep(s(again.data, "state") as FindingState, event);
        if (again !== undefined && step !== null && step.applied) {
          await c.findings.update(again.id, { state: step.machine, note: carried.reason }, { scope, merge: true });
          suppressed += 1;
        }
      }
    }
  }
  return { resolved, suppressed };
}

/** The verdicts of the verification pass. A verdict is kept on the finding; `blocking: true` adds a block, nothing here removes one. */
export async function recordVerdicts(c: Collections, scope: PluginScope, reviewId: string, verdicts: readonly unknown[]) {
  if ((await c.reviews.get(reviewId, [scope])) === null) throw new ReviewRefused(`no review ${reviewId} in this scope`);
  const updated: { id: string; verdict: FindingVerdict }[] = [];
  const refused: { index: number; error: string }[] = [];
  for (const [index, raw] of verdicts.entries()) {
    const v = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const id = typeof v["finding_id"] === "string" ? v["finding_id"] : "";
    const verdict = (Object.values(FindingVerdict) as string[]).includes(v["verdict"] as string) ? (v["verdict"] as FindingVerdict) : null;
    const row = id === "" ? null : await c.findings.get(id, [scope]);
    if (verdict === null) refused.push({ index, error: `verdict must be one of ${Object.values(FindingVerdict).join(", ")}` });
    else if (row === null || s(row.data, "review_id") !== reviewId) refused.push({ index, error: `no finding ${id} in review ${reviewId}` });
    else {
      const reason = typeof v["blocking_reason"] === "string" && (Object.values(BlockingReason) as string[]).includes(v["blocking_reason"]) ? v["blocking_reason"] : BlockingReason.Finding;
      await c.findings.update(id, { verdict, ...(v["blocking"] === true ? { blocking: true, blocking_reason: reason } : {}) }, { scope, merge: true });
      updated.push({ id, verdict });
    }
  }
  return { updated, refused };
}

// ---------------------------------------------------------------------------------------------------------------------
// The merge gate (Gate.ts is the pure part; the row in `gates` is the record)

export interface GateOptions {
  readonly ciStatus?: CiStatus;
  readonly changedLines?: number;
  readonly changedLineCap?: number;
  readonly riskyPathGlobs?: readonly string[];
  /** The head of the pull request now; defaults to the head of the review. */
  readonly currentHeadSha?: string;
}

/** Who waived, why and when (ISO time). */
export interface GateWaiverRecord {
  readonly actor: string;
  readonly reason: string;
  readonly at: string;
}

interface GateAnswerBase {
  readonly review_id: string;
  readonly head_sha: string;
  readonly reasons: readonly BlockingReason[];
  readonly counts: GateCounts | null;
  readonly blocking_findings: readonly string[];
  readonly status: CommitStatusPayload;
}

/** A waived gate carries its waiver; every other gate state has none. */
export type GateAnswer = GateAnswerBase &
  (
    | { readonly gate: typeof GateState.Waived; readonly waiver: GateWaiverRecord }
    | { readonly gate: Exclude<GateState, typeof GateState.Waived>; readonly waiver: null }
  );

const gateId = (reviewId: string, head: string): string => `gt-${reviewId}-${pathHash(head)}`;
const memberContext: GateContext = { isProjectMember: true };
const GATE_EVENT_FOR_LEDGER: Partial<Record<ReviewState, GateEvent>> = {
  [ReviewState.Complete]: GateEvent.ReviewFinalOk,
  [ReviewState.Partial]: GateEvent.ReviewFinalOk,
  [ReviewState.Failed]: GateEvent.ReviewFinalFailed,
  [ReviewState.Cancelled]: GateEvent.ReviewFinalFailed,
  [ReviewState.Skipped]: GateEvent.ReviewFinalSkipped,
};

const errorMachine = (headSha: string, message: string): GateMachine => ({ state: GateState.Error, headSha, message });

function ledgerEvent(kind: GateEvent, ledger: ReviewState): GateEventInput {
  switch (kind) {
    case GateEvent.ReviewFinalOk:
      return { kind, ledger };
    case GateEvent.ReviewFinalFailed:
      return { kind, ledger };
    default:
      return { kind: GateEvent.ReviewFinalSkipped, ledger };
  }
}

/** Drives the gate machine from a fresh state: the ledger event, then (when it is evaluating) the event of the rule verdict. Any refusal is an error state. */
function driveGate(headSha: string, ledger: ReviewState, verdict: GateVerdict, partialFiles: readonly string[]): GateMachine {
  const kind = GATE_EVENT_FOR_LEDGER[ledger];
  if (kind === undefined) return errorMachine(headSha, `review not final (${ledger})`);
  const first = gateStep(newGate(headSha), ledgerEvent(kind, ledger), memberContext);
  if (!first.applied) return errorMachine(headSha, first.reason ?? "ledger event refused");
  if (first.state.state !== GateState.Evaluating) return first.state;
  const rules = ((): GateEventInput => {
    switch (verdict.state) {
      case GateState.Passed:
        return { kind: GateEvent.RulesPass, partialFiles };
      case GateState.Blocked:
      case GateState.Waived:
        return { kind: GateEvent.RulesBlock, reasons: verdict.reasons, counts: verdict.counts };
      default:
        return { kind: GateEvent.RulesError, message: verdict.status.description };
    }
  })();
  const second = gateStep(first.state, rules, memberContext);
  if (!second.applied) return errorMachine(headSha, second.reason ?? "rules event refused");
  if (verdict.state !== GateState.Waived || verdict.waiver === undefined) return second.state;
  const waived = gateStep(second.state, { kind: GateEvent.Waive, waiver: verdict.waiver }, memberContext);
  return waived.applied ? waived.state : errorMachine(headSha, waived.reason ?? "waiver refused");
}

function viewOf(machine: GateMachine): GateView {
  const base = { state: machine.state, headSha: machine.headSha };
  switch (machine.state) {
    case GateState.Blocked:
      return { ...base, blocking: machine.reasons.map((reason) => ({ reason })) };
    case GateState.Waived:
      return { ...base, blocking: [], waivedBy: machine.waiver.actor, waiverReason: machine.waiver.reason };
    default:
      return { ...base, blocking: [] };
  }
}

const gateRowOf = (machine: GateMachine, status: CommitStatusPayload) => ({
  head_sha: machine.headSha,
  state: machine.state,
  reason: machine.state === GateState.Blocked ? machine.reasons.join(",") : machine.state === GateState.Error ? machine.message : machine.state === GateState.Passed ? machine.description : "",
  counts: machine.state === GateState.Blocked ? JSON.stringify(machine.counts) : "",
  status_state: status.state,
  status_description: status.description,
});

/** Writes the gate row of (review, head): created once, then updated. */
async function saveGate(c: Collections, scope: PluginScope, reviewId: string, machine: GateMachine, status: CommitStatusPayload, blocking: readonly string[]) {
  const id = gateId(reviewId, machine.headSha);
  const existing = await c.gates.get(id, [scope]);
  const waiver = machine.state === GateState.Waived ? { waived_by: machine.waiver.actor, waived_reason: machine.waiver.reason, waived_at: Date.parse(machine.waiver.at) } : { waived_by: "", waived_reason: "", waived_at: 0 };
  const data = { review_id: reviewId, ...gateRowOf(machine, status), blocking_findings: JSON.stringify(blocking), ...waiver };
  if (existing === null) await c.gates.create(data, { scope, id });
  else await c.gates.update(id, data, { scope, merge: true });
}

const answerOf = (reviewId: string, machine: GateMachine, status: CommitStatusPayload, blocking: readonly string[]): GateAnswer => {
  const base = {
    review_id: reviewId,
    head_sha: machine.headSha,
    reasons: machine.state === GateState.Blocked ? machine.reasons : [],
    counts: machine.state === GateState.Blocked ? machine.counts : null,
    blocking_findings: blocking,
    status,
  };
  return machine.state === GateState.Waived
    ? { ...base, gate: machine.state, waiver: { actor: machine.waiver.actor, reason: machine.waiver.reason, at: machine.waiver.at } }
    : { ...base, gate: machine.state, waiver: null };
};

/** The changed lines of the selected files: the added and removed lines of their diffs. */
const changedLinesOf = (diffs: readonly string[]): number => diffs.reduce((sum, d) => sum + d.split("\n").filter((l) => (l.startsWith("+") && !l.startsWith("+++")) || (l.startsWith("-") && !l.startsWith("---"))).length, 0);

/**
 * Evaluates the merge gate of a review head and stores the verdict. It reads the ledger (the items) and the findings, runs the rules of
 * the review's depth and returns the commit status payload. It fails closed: a review that is not final, failed or cancelled, a
 * malformed input or any thrown error gives state `error` and an error status, never `passed`. A partial review is never a plain
 * approval: it passes only with the unreviewed files named. A waiver of the same head stays in force.
 */
export async function evaluateGateFor(c: Collections, scope: PluginScope, reviewId: string, options: GateOptions = {}, nowMs: number = Date.now()): Promise<GateAnswer> {
  const review = await c.reviews.get(reviewId, [scope]);
  if (review === null) throw new ReviewRefused(`no review ${reviewId} in this scope`);
  const head = s(review.data, "head");
  const ledger = s(review.data, "state") as ReviewState;
  let blocking: string[] = [];
  let machine: GateMachine;
  try {
    const items = await all(c.items, scope, where(reviewId));
    const findings = await all(c.findings, scope, where(reviewId));
    const depth = parseDepth(s(review.data, "depth"));
    const row = await c.gates.get(gateId(reviewId, head), [scope]);
    const waiver = row !== null && s(row.data, "state") === GateState.Waived ? { actor: s(row.data, "waived_by"), reason: s(row.data, "waived_reason"), at: new Date(n(row.data, "waived_at")).toISOString(), headSha: head } : undefined;
    const live = items.filter((i) => s(i.data, "state") !== ItemState.Excluded);
    const failed = live.filter((i) => s(i.data, "state") === ItemState.Failed).map((i) => s(i.data, "path"));
    const verdict = evaluateGate({
      ledger: { state: ledger, items: live.map((i) => ({ path: s(i.data, "path"), failed: s(i.data, "state") === ItemState.Failed })) },
      findings: findings.map((f): GateFinding & { id: string } => ({
        id: f.id, severity: s(f.data, "severity") as FindingSeverity, category: s(f.data, "category") as FindingCategory, state: s(f.data, "state") as FindingState,
        ...(s(f.data, "verdict") === "" ? {} : { verdict: s(f.data, "verdict") as FindingVerdict }),
        // the stored flag is the model's: it can add a block; the severity bar stays in force when it is false
        modelBlocking: f.data["blocking"] === true,
      })),
      ciStatus: options.ciStatus ?? CiStatus.Unknown,
      changedLines: options.changedLines ?? changedLinesOf(live.map((i) => s(i.data, "diff"))),
      changedLineCap: options.changedLineCap ?? DEFAULT_CHANGED_LINE_CAP,
      riskyPathGlobs: options.riskyPathGlobs ?? [],
      depth,
      headSha: head,
      currentHeadSha: options.currentHeadSha ?? head,
      ...(waiver === undefined ? {} : { waiver }),
    });
    blocking = verdict.blockingFindings.map((f) => (f as GateFinding & { id: string }).id);
    machine = driveGate(head, ledger, verdict, failed);
  } catch (error) {
    machine = errorMachine(head, error instanceof Error ? error.message : String(error));
    blocking = [];
  }
  const status = commitStatusPayload(viewOf(machine), GATE_STATUS_CONTEXT);
  try {
    await saveGate(c, scope, reviewId, machine, status, blocking);
  } catch {
    // the answer is still the verdict: a gate that cannot be saved is not a pass, and the answer says so
    if (machine.state === GateState.Passed || machine.state === GateState.Waived) {
      const failedSave = errorMachine(head, "gate could not be saved");
      return answerOf(reviewId, failedSave, commitStatusPayload(viewOf(failedSave), GATE_STATUS_CONTEXT), []);
    }
  }
  return answerOf(reviewId, machine, status, blocking);
}

/** A waiver of a blocked gate by a project member: a non-empty reason, the actor and the time are kept, and it holds for this head only. */
export async function waiveGate(c: Collections, scope: PluginScope, reviewId: string, input: { readonly actor: string; readonly reason: string; readonly headSha?: string }, nowMs: number = Date.now()): Promise<GateAnswer> {
  const actor = input.actor.trim();
  const reason = input.reason.trim();
  if (actor === "") throw new ReviewRefused("a waiver needs an actor");
  if (reason === "") throw new ReviewRefused("a waiver needs a reason");
  const review = await c.reviews.get(reviewId, [scope]);
  if (review === null) throw new ReviewRefused(`no review ${reviewId} in this scope`);
  const head = s(review.data, "head");
  const row = await c.gates.get(gateId(reviewId, head), [scope]);
  if (row === null) throw new ReviewRefused(`review ${reviewId} has no gate for head ${head}: evaluate it first`);
  const stored = s(row.data, "state");
  if (stored !== GateState.Blocked) throw new ReviewRefused(`${GateEvent.Waive} in ${stored}: only a blocked gate can be waived`);
  const machine: GateMachine = { state: GateState.Blocked, headSha: head, reasons: s(row.data, "reason").split(",") as BlockingReason[], counts: JSON.parse(s(row.data, "counts")) as GateCounts };
  const step = gateStep(machine, { kind: GateEvent.Waive, waiver: { actor, reason, at: new Date(nowMs).toISOString(), headSha: input.headSha ?? head } }, memberContext);
  if (!step.applied) throw new ReviewRefused(step.reason ?? "waiver refused");
  const status = commitStatusPayload(viewOf(step.state), GATE_STATUS_CONTEXT);
  const blocking = JSON.parse(s(row.data, "blocking_findings") || "[]") as string[];
  await saveGate(c, scope, reviewId, step.state, status, blocking);
  return answerOf(reviewId, step.state, status, blocking);
}

export interface PostPlanOptions {
  readonly maxInline?: number;
  readonly severityFloor?: FindingSeverity;
}

/** What to post for a review, from the comments the caller read (no network here): `Post.planPosting` over the review's findings and diffs. */
export async function postPlanFor(c: Collections, scope: PluginScope, reviewId: string, existing: readonly ExistingComment[], options: PostPlanOptions = {}): Promise<PostingPlan> {
  if ((await c.reviews.get(reviewId, [scope])) === null) throw new ReviewRefused(`no review ${reviewId} in this scope`);
  const findings = (await all(c.findings, scope, where(reviewId))).map((f): PostFinding => ({
    id: f.id, path: s(f.data, "path"), start_line: n(f.data, "start_line"), end_line: n(f.data, "end_line"), severity: s(f.data, "severity"), category: s(f.data, "category"),
    state: s(f.data, "state") as FindingState, content: s(f.data, "content"), ...(s(f.data, "suggestion_code") === "" ? {} : { suggestion_code: s(f.data, "suggestion_code") }),
  }));
  const diffs: Record<string, string> = {};
  for (const i of await all(c.items, scope, where(reviewId))) diffs[s(i.data, "path")] = s(i.data, "diff");
  return planPosting(findings, existing, diffs, { maxInline: options.maxInline ?? MAX_POSTED, severityFloor: options.severityFloor ?? FindingSeverity.Low });
}

/** Cancels a review that has not ended: open files fail as `cancelled`. */
export async function cancelReview(c: Collections, scope: PluginScope, reviewId: string) {
  const step = await applyToReview(c, scope, reviewId, { kind: ReviewEventKind.Cancel });
  if (!step.applied) throw new ReviewRefused(step.reason ?? "not cancelled");
  const open = await all(c.items, scope, where(reviewId, [{ field: "state", op: "eq", value: ItemState.Selected }]));
  for (const item of open) await c.items.update(item.id, { state: ItemState.Failed, failure_class: FailureClass.Cancelled, reason: "review cancelled" }, { scope, merge: true });
  return { review: step.machine.state, swept: open.length };
}

/** A person's (or an agent's) triage of one finding. `note` is kept with it. */
export async function triageFinding(c: Collections, scope: PluginScope, findingId: string, target: FindingState, note: string) {
  const event = eventForTriage(target);
  if (event === null) throw new ReviewRefused(`a finding cannot be set to ${target} by triage`);
  for (let attempt = 0; ; attempt++) {
    const row = await c.findings.get(findingId, [scope]);
    if (row === null) throw new ReviewRefused(`no finding ${findingId} in this scope`);
    const step = findingStep(s(row.data, "state") as FindingState, event);
    if (!step.applied) throw new ReviewRefused(step.reason ?? "not applied");
    try {
      await c.findings.update(findingId, { state: step.machine, ...(note === "" ? {} : { note }) }, { scope, expectedVersion: row.version, merge: true });
      return { id: findingId, state: step.machine };
    } catch (error) {
      if (!isConflict(error) || attempt >= RETRIES) throw error;
    }
  }
}

/** The review as the model or a person reads it: its row, its files, its findings, the next round's block, and the report. */
export async function readReview(c: Collections, scope: PluginScope, reviewId: string, path: string | null) {
  const review = await c.reviews.get(reviewId, [scope]);
  if (review === null) throw new ReviewRefused(`no review ${reviewId} in this scope`);
  const items = await all(c.items, scope, where(reviewId));
  const findings = await all(c.findings, scope, where(reviewId));
  const itemRows = items.map((i) => ({ path: s(i.data, "path"), state: s(i.data, "state") as ItemState, failure_class: s(i.data, "failure_class"), reason: s(i.data, "reason") }));
  const findingRows = findings.map((f) => ({
    id: f.id, path: s(f.data, "path"), state: s(f.data, "state") as FindingState, severity: s(f.data, "severity"), category: s(f.data, "category"),
    start_line: n(f.data, "start_line"), end_line: n(f.data, "end_line"), content: s(f.data, "content"), existing_code: s(f.data, "existing_code"), suggestion_code: s(f.data, "suggestion_code"),
    pre_existing: f.data["pre_existing"] === true, failure_scenario: s(f.data, "failure_scenario"), verdict: s(f.data, "verdict"), blocking: f.data["blocking"] === true,
    blocking_reason: s(f.data, "blocking_reason"), revises: s(f.data, "revises"),
  }));
  const filtered = path === null ? findingRows : findingRows.filter((f) => f.path === normalisePath(path));
  const live: ConfirmedEntry[] = findingRows.filter((f) => f.state === FindingState.Pending || f.state === FindingState.Confirmed);
  return {
    review: { id: reviewId, state: s(review.data, "state"), mode: s(review.data, "mode"), title: s(review.data, "title"), base: s(review.data, "base"), head: s(review.data, "head"), final: isFinalReview(s(review.data, "state") as ReviewState) },
    items: itemRows,
    findings: filtered,
    confirmed_findings: confirmedBlock(live),
    report: renderReport({ title: s(review.data, "title") || "Review", state: s(review.data, "state"), items: itemRows, findings: findingRows }),
  };
}

