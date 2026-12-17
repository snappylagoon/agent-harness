import { createHash } from "node:crypto";

import { AiErrorCode, newShortId, sessionIdOfConversation } from "@agent-harness/core";
import type { PluginCollection, PluginScope } from "@agent-harness/plugin-data";

import { resolveLines } from "./Anchor";
import { confirmedBlock, reachedCap } from "./Confirmed";
import type { ConfirmedEntry } from "./Confirmed";
import { duplicateOf } from "./Dedupe";
import { fingerprintOf, normalisePath, parseFiled } from "./Finding";
import { FailureClass, FindingState, ItemState, ReviewState } from "./Names";
import type { FindingCategory, ReviewMode } from "./Names";
import { DoneState } from "./Names";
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
  readonly files: readonly (DiffFile & { readonly diff: string })[];
  readonly select: SelectOptions;
}

export interface FileInput {
  readonly reviewId: string;
  readonly findings: readonly unknown[];
  readonly round: number;
}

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

/** Starts a review: the gates decide each file, the items are written, the review moves to running (or skipped). */
export async function startReview(c: Collections, scope: PluginScope, input: StartInput) {
  const reviewId = idOf("rv");
  const seen = new Set<string>();
  const picked = input.files.flatMap((file) => {
    const path = normalisePath(file.path);
    if (path === "" || seen.has(path)) return [];
    seen.add(path);
    return [{ file, path, decision: selectFile({ ...file, path }, input.select) }];
  });
  await c.reviews.create(
    { state: ReviewState.Selecting, mode: input.mode, base: input.base, head: input.head, title: input.title, background: input.background, effort: input.effort, failure: "", files_selected: 0, files_excluded: 0 },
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
  const filed: { id: string; path: string; start_line: number; end_line: number; located: boolean }[] = [];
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
    const id = idOf("fd");
    await c.findings.create(
      {
        review_id: input.reviewId, path: f.path, state: FindingState.Pending, severity: f.severity, category: f.category, start_line: start, end_line: end,
        side: anchor?.side ?? "", content: f.content, existing_code: f.existing_code, suggestion_code: f.suggestion_code ?? "", fingerprint, round: input.round, note: "",
      },
      { scope, id },
    );
    known.push(candidate);
    filed.push({ id, path: f.path, start_line: start, end_line: end, located: start > 0 });
  }
  return { filed, duplicates, refused, total: known.length, cap_reached: reachedCap(known.length) };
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
  return { review: step.machine.state, swept: items.length, ...tally };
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

