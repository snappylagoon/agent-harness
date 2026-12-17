import type { IToolCall, IToolEntry } from "@agent-harness/kernel";
import type { PluginScope } from "@agent-harness/plugin-data";

import { DEFAULT_MAX_DIFF_BYTES } from "./Select";
import { CiStatus } from "./Gate";
import { BlockingReason, DoneState, FailureClass, FileStatus, FindingSeverity, FindingState, FindingVerdict, ReviewDepth, ReviewMode, ReviewOp } from "./Names";
import type { ExistingComment } from "./Post";
import { ReviewRefused, cancelReview, doneItem, evaluateGateFor, fileFindings, finishReview, postPlanFor, readReview, recordVerdicts, sessionScope, startReview, triageFinding, waiveGate } from "./Store";
import type { Collections, GateOptions } from "./Store";

/** Ops: the tool is one tool with an `op`, as `file_read` and `issue_read` are. `cancel` is a person's op and rides on `finish`'s shape. */
export const CANCEL_OP = "cancel";

/** The ops of the merge gate and of posting. They ride beside `ReviewOp` (Names.ts) like `cancel`: the gate is a person's or a runner's step, not the reviewer's. */
export const GateOp = { Gate: "gate", Waive: "waive", Verify: "verify", PostPlan: "post_plan" } as const;
export type GateOp = (typeof GateOp)[keyof typeof GateOp];
const ALL_OPS: readonly string[] = [...Object.values(ReviewOp), CANCEL_OP, ...Object.values(GateOp)];

const FILE_SCHEMA = {
  type: "object",
  properties: {
    path: { type: "string" },
    status: { type: "string", enum: Object.values(FileStatus) },
    size: { type: "integer", description: "bytes of this file's diff" },
    diff: { type: "string", description: "the file's unified diff" },
    binary: { type: "boolean" },
  },
  required: ["path", "status", "diff"],
} as const;

const FINDING_SCHEMA = {
  type: "object",
  properties: {
    path: { type: "string" },
    content: { type: "string", description: "what is wrong, why, and the smallest fix" },
    existing_code: { type: "string", description: "the exact code the finding is about, copied from the diff" },
    category: { type: "string", enum: ["bug", "security", "performance", "maintainability", "test", "style", "documentation", "other"] },
    severity: { type: "string", enum: ["critical", "high", "medium", "low"] },
    suggestion_code: { type: "string", description: "replacement code, when there is one" },
    failure_scenario: { type: "string", description: "the input or state that makes it fail, and what goes wrong" },
    pre_existing: { type: "boolean", description: "true when the code was already wrong before this change" },
    blocking: { type: "boolean", description: "true when this finding must stop the merge; false does not lift a block the severity sets" },
    blocking_reason: { type: "string", enum: Object.values(BlockingReason) },
  },
  required: ["path", "content", "existing_code", "category", "severity"],
} as const;

export const REVIEW_TOOL_DESCRIPTION =
  "Keep the record of a code review. `op`: `start` (a new review from `mode`, `base`, `head`, `files` with each file's unified `diff`; files that cannot be reviewed are listed with the reason), " +
  "`file` (file `findings` for a `review_id`: each needs `path`, `content`, `existing_code` copied from the diff, `category` and `severity`; lines are found from `existing_code`; a repeat is dropped), " +
  "`done` (`review_id`, `path`, `state` DONE or FAILED: call it once per file when you have reviewed it), `read` (`review_id`, optional `path`: the files, the findings, what is already filed and the report), " +
  "`triage` (`finding_id`, `state` confirmed, dismissed, false_positive, applied or pending, optional `note`), `finish` (`review_id`: closes files still open as failed, gives the final state and carries earlier findings of the same base over), `cancel` (`review_id`). " +
  "`start` takes an optional `depth` (quick, standard or deep; standard when absent). A finding may also carry `failure_scenario`, `pre_existing` and `blocking`. " +
  "Merge gate: `verify` (`review_id`, `verdicts`: each `finding_id` and `verdict` confirmed, plausible or refuted), `gate` (`review_id`, optional `ci_status`, `changed_lines`, `risky_paths`, `current_head`: rules over the ledger and findings; returns the gate state and a commit status; it fails closed, so an error is never a pass), " +
  "`waive` (`review_id`, `reason`, `actor`: a project member waives a blocked gate for this head only), `post_plan` (`review_id`, `existing_comments` you read from the pull request: returns what to create, update or skip; nothing is posted). " +
  "A review belongs to this chat, or to `project_id` when given. File findings only for files of the review, only for code the change touches, and do not repeat what `read` shows as filed.";

export const REVIEW_INPUT_SCHEMA = {
  type: "object",
  properties: {
    op: { type: "string", enum: ALL_OPS },
    depth: { type: "string", enum: Object.values(ReviewDepth), description: "for `start`: how deep the review looks; standard when absent" },
    verdicts: { type: "array", items: { type: "object", properties: { finding_id: { type: "string" }, verdict: { type: "string", enum: Object.values(FindingVerdict) }, blocking: { type: "boolean" }, blocking_reason: { type: "string", enum: Object.values(BlockingReason) } }, required: ["finding_id", "verdict"] } },
    actor: { type: "string", description: "for `waive`: who waives" },
    head_sha: { type: "string", description: "for `waive`: the head the waiver is for; it must be the review's head" },
    ci_status: { type: "string", enum: Object.values(CiStatus) },
    changed_lines: { type: "integer" },
    risky_paths: { type: "array", items: { type: "string" }, description: "globs of files that must be reviewed (deep depth)" },
    current_head: { type: "string", description: "the pull request's head now" },
    existing_comments: { type: "array", items: { type: "object", properties: { id: { type: "string" }, body: { type: "string" }, path: { type: "string" }, line: { type: "integer" }, authored_by_plugin: { type: "boolean" } }, required: ["id", "body"] } },
    max_inline: { type: "integer" },
    severity_floor: { type: "string", enum: Object.values(FindingSeverity) },
    review_id: { type: "string" },
    project_id: { type: "string", description: "keep the review under this project instead of this chat" },
    mode: { type: "string", enum: Object.values(ReviewMode) },
    base: { type: "string" },
    head: { type: "string" },
    title: { type: "string" },
    background: { type: "string", description: "what the change is for, in the author's words" },
    effort: { type: "string", enum: ["low", "medium", "high"] },
    files: { type: "array", items: FILE_SCHEMA },
    exclude: { type: "array", items: { type: "string" }, description: "globs of files never reviewed" },
    include: { type: "array", items: { type: "string" }, description: "globs of files that skip the extension and default-path gates" },
    path: { type: "string" },
    state: { type: "string", description: "for `done`: DONE or FAILED; for `triage`: a finding state" },
    failure_class: { type: "string", enum: Object.values(FailureClass) },
    reason: { type: "string" },
    findings: { type: "array", items: FINDING_SCHEMA },
    round: { type: "integer" },
    finding_id: { type: "string" },
    note: { type: "string" },
  },
  required: ["op"],
} as const;

type Input = Readonly<Record<string, unknown>>;
const str = (input: Input, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const strList = (input: Input, key: string): string[] => (Array.isArray(input[key]) ? (input[key] as unknown[]).filter((v): v is string => typeof v === "string") : []);
const json = (value: unknown): string => JSON.stringify(value, null, 2);
const oneOf = <T extends string>(values: Readonly<Record<string, T>>, raw: string): T | null => (Object.values(values) as string[]).includes(raw) ? (raw as T) : null;

function scopeOf(input: Input, call: IToolCall | undefined): PluginScope {
  const project = str(input, "project_id");
  if (project !== "") return { kind: "project", id: project };
  const conversation = typeof call?.extras?.["conversationId"] === "string" ? call.extras["conversationId"] : null;
  const session = sessionScope(conversation);
  if (session === null) throw new ReviewRefused("this call has no chat: pass `project_id`");
  return session;
}

/** The registry entry of the tool. `open` hands the three collection handles (declared once by the plugin). */
export function reviewToolEntry(collections: () => Collections): IToolEntry {
  return {
    description: REVIEW_TOOL_DESCRIPTION,
    access: "write",
    inputSchema: REVIEW_INPUT_SCHEMA as unknown as Record<string, unknown>,
    async handler(input: Record<string, unknown>, call: IToolCall): Promise<string> {
      try {
        return json(await run(collections(), input, call));
      } catch (error) {
        if (error instanceof ReviewRefused) return json({ error: error.message });
        throw error;
      }
    },
  };
}

function gateOptions(input: Input): GateOptions {
  const ci = oneOf(CiStatus, str(input, "ci_status"));
  const lines = input["changed_lines"];
  return {
    ...(ci === null ? {} : { ciStatus: ci }),
    ...(typeof lines === "number" && lines >= 0 ? { changedLines: Math.floor(lines) } : {}),
    ...(Array.isArray(input["risky_paths"]) ? { riskyPathGlobs: strList(input, "risky_paths") } : {}),
    ...(str(input, "current_head") === "" ? {} : { currentHeadSha: str(input, "current_head") }),
  };
}

const existingComments = (input: Input): ExistingComment[] =>
  (Array.isArray(input["existing_comments"]) ? (input["existing_comments"] as Record<string, unknown>[]) : []).flatMap((c) =>
    typeof c?.["id"] === "string" && typeof c["body"] === "string"
      ? [{ id: c["id"], body: c["body"], authoredByPlugin: c["authored_by_plugin"] === true, ...(typeof c["path"] === "string" ? { path: c["path"] } : {}), ...(typeof c["line"] === "number" ? { line: c["line"] } : {}) }]
      : [],
  );

async function run(c: Collections, input: Input, call: IToolCall | undefined): Promise<unknown> {
  const op = str(input, "op");
  const reviewId = str(input, "review_id");
  const need = (name: string, value: string): string => {
    if (value === "") throw new ReviewRefused(`${name} is required for op ${op}`);
    return value;
  };
  switch (op) {
    case ReviewOp.Start: {
      const rawFiles = Array.isArray(input["files"]) ? (input["files"] as Record<string, unknown>[]) : [];
      if (rawFiles.length === 0) throw new ReviewRefused("files is required for op start");
      const files = rawFiles.flatMap((f) => {
        const status = oneOf(FileStatus, typeof f["status"] === "string" ? f["status"] : "");
        const diff = typeof f["diff"] === "string" ? f["diff"] : "";
        if (typeof f["path"] !== "string" || status === null) return [];
        return [{ path: f["path"], status, diff, size: typeof f["size"] === "number" ? f["size"] : Buffer.byteLength(diff), binary: f["binary"] === true }];
      });
      if (files.length !== rawFiles.length) throw new ReviewRefused("every file needs a path and a status (added, modified, deleted or renamed)");
      return await startReview(c, scopeOf(input, call), {
        mode: oneOf(ReviewMode, str(input, "mode")) ?? ReviewMode.Workspace,
        base: str(input, "base"),
        head: str(input, "head"),
        title: str(input, "title") || "Code review",
        background: str(input, "background"),
        effort: str(input, "effort") || "medium",
        depth: str(input, "depth"),
        files,
        select: { exclude: strList(input, "exclude"), include: strList(input, "include"), maxDiffBytes: DEFAULT_MAX_DIFF_BYTES },
      });
    }
    case ReviewOp.File:
      return await fileFindings(c, scopeOf(input, call), {
        reviewId: need("review_id", reviewId),
        findings: Array.isArray(input["findings"]) ? (input["findings"] as unknown[]) : [],
        round: typeof input["round"] === "number" && input["round"] > 0 ? Math.floor(input["round"]) : 1,
      });
    case ReviewOp.Done: {
      const state = oneOf(DoneState, str(input, "state").toUpperCase());
      if (state === null) throw new ReviewRefused("state must be DONE or FAILED");
      return await doneItem(c, scopeOf(input, call), need("review_id", reviewId), need("path", str(input, "path")), state, oneOf(FailureClass, str(input, "failure_class")) ?? FailureClass.Unknown, str(input, "reason"));
    }
    case ReviewOp.Read:
      return await readReview(c, scopeOf(input, call), need("review_id", reviewId), str(input, "path") === "" ? null : str(input, "path"));
    case ReviewOp.Triage: {
      const state = oneOf(FindingState, str(input, "state"));
      if (state === null) throw new ReviewRefused(`state must be one of ${Object.values(FindingState).join(", ")}`);
      return await triageFinding(c, scopeOf(input, call), need("finding_id", str(input, "finding_id")), state, str(input, "note"));
    }
    case ReviewOp.Finish:
      return await finishReview(c, scopeOf(input, call), need("review_id", reviewId), oneOf(FailureClass, str(input, "failure_class")) ?? FailureClass.Unknown);
    case CANCEL_OP:
      return await cancelReview(c, scopeOf(input, call), need("review_id", reviewId));
    case GateOp.Verify:
      return await recordVerdicts(c, scopeOf(input, call), need("review_id", reviewId), Array.isArray(input["verdicts"]) ? (input["verdicts"] as unknown[]) : []);
    case GateOp.Gate:
      return await evaluateGateFor(c, scopeOf(input, call), need("review_id", reviewId), gateOptions(input));
    case GateOp.Waive: {
      const fromCall = typeof call?.extras?.["actor"] === "string" ? call.extras["actor"] : "";
      return await waiveGate(c, scopeOf(input, call), need("review_id", reviewId), { actor: str(input, "actor") || fromCall, reason: str(input, "reason"), ...(str(input, "head_sha") === "" ? {} : { headSha: str(input, "head_sha") }) });
    }
    case GateOp.PostPlan: {
      const plan = await postPlanFor(c, scopeOf(input, call), need("review_id", reviewId), existingComments(input), {
        ...(typeof input["max_inline"] === "number" && input["max_inline"] >= 0 ? { maxInline: Math.floor(input["max_inline"]) } : {}),
        ...(oneOf(FindingSeverity, str(input, "severity_floor")) === null ? {} : { severityFloor: oneOf(FindingSeverity, str(input, "severity_floor"))! }),
      });
      const planned = (p: { findingId: string; path: string; line: number; startLine?: number; body: string; commentId?: string }) => ({
        finding_id: p.findingId, path: p.path, line: p.line, ...(p.startLine === undefined ? {} : { start_line: p.startLine }), ...(p.commentId === undefined ? {} : { comment_id: p.commentId }), body: p.body,
      });
      return { create: plan.create.map(planned), update: plan.update.map(planned), skip: plan.skip.map(planned), to_summary: plan.toSummary.map((e) => ({ finding_id: e.finding.id, reason: e.reason })) };
    }
    default:
      throw new ReviewRefused(`op must be one of ${ALL_OPS.join(", ")}`);
  }
}
