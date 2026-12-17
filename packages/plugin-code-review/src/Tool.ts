import type { IToolCall, IToolEntry } from "@agent-harness/kernel";
import type { PluginScope } from "@agent-harness/plugin-data";

import { DEFAULT_MAX_DIFF_BYTES } from "./Select";
import { DoneState, FailureClass, FileStatus, FindingState, ReviewMode, ReviewOp } from "./Names";
import { ReviewRefused, cancelReview, doneItem, fileFindings, finishReview, readReview, sessionScope, startReview, triageFinding } from "./Store";
import type { Collections } from "./Store";

/** Ops: the tool is one tool with an `op`, as `file_read` and `issue_read` are. `cancel` is a person's op and rides on `finish`'s shape. */
export const CANCEL_OP = "cancel";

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
  },
  required: ["path", "content", "existing_code", "category", "severity"],
} as const;

export const REVIEW_TOOL_DESCRIPTION =
  "Keep the record of a code review. `op`: `start` (a new review from `mode`, `base`, `head`, `files` with each file's unified `diff`; files that cannot be reviewed are listed with the reason), " +
  "`file` (file `findings` for a `review_id`: each needs `path`, `content`, `existing_code` copied from the diff, `category` and `severity`; lines are found from `existing_code`; a repeat is dropped), " +
  "`done` (`review_id`, `path`, `state` DONE or FAILED: call it once per file when you have reviewed it), `read` (`review_id`, optional `path`: the files, the findings, what is already filed and the report), " +
  "`triage` (`finding_id`, `state` confirmed, dismissed, false_positive, applied or pending, optional `note`), `finish` (`review_id`: closes files still open as failed and gives the final state), `cancel` (`review_id`). " +
  "A review belongs to this chat, or to `project_id` when given. File findings only for files of the review, only for code the change touches, and do not repeat what `read` shows as filed.";

export const REVIEW_INPUT_SCHEMA = {
  type: "object",
  properties: {
    op: { type: "string", enum: [...Object.values(ReviewOp), CANCEL_OP] },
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
    default:
      throw new ReviewRefused(`op must be one of ${[...Object.values(ReviewOp), CANCEL_OP].join(", ")}`);
  }
}
