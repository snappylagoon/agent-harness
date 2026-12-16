import { expect, test } from "bun:test";

import { WorkspaceDialogEventKind as K, WorkspaceDialogStatus as S, initialWorkspaceDialog, reduceWorkspaceDialog } from "@agent-harness/app/features/workspaces/WorkspaceDialogState";
import type { WorkspaceDialogEvent, WorkspaceDialogState } from "@agent-harness/app/features/workspaces/WorkspaceDialogState";

type St = WorkspaceDialogState<string>;
type Ev = WorkspaceDialogEvent<string>;
const error = { code: "x", message: "boom", details: null };
const idle: St = { status: S.Idle };
const submitting: St = { status: S.Submitting };
const done: St = { status: S.Done, result: "r" };
const failed: St = { status: S.Failed, error };
const submit: Ev = { kind: K.Submit };
const succeeded: Ev = { kind: K.Succeeded, result: "r" };
const fail: Ev = { kind: K.Failed, error };
const reset: Ev = { kind: K.Reset };

const table: [string, St, Ev, St][] = [
  ["idle submit", idle, submit, submitting],
  ["failed submit retries", failed, submit, submitting],
  ["submitting submit is ignored", submitting, submit, submitting],
  ["done submit is ignored", done, submit, done],
  ["submitting succeeded", submitting, succeeded, done],
  ["submitting failed", submitting, fail, failed],
  ["idle succeeded is stale", idle, succeeded, idle],
  ["done failed is stale", done, fail, done],
  ["failed succeeded is stale", failed, succeeded, failed],
  ["done reset", done, reset, idle],
  ["submitting reset", submitting, reset, idle],
];

test.each(table)("%s", (_name, state, event, next) => {
  expect(reduceWorkspaceDialog(state, event)).toEqual(next);
});

test("initial state is idle", () => {
  expect(initialWorkspaceDialog()).toEqual(idle);
});
