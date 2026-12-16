import { expect, test } from "bun:test";

import { WorkspacesEventKind as K, WorkspacesStatus as S, initialWorkspaces, reduceWorkspaces, workspacesItems } from "@agent-harness/app/features/workspaces/WorkspacesState";
import type { WorkspacesEvent, WorkspacesState } from "@agent-harness/app/features/workspaces/WorkspacesState";

type St = WorkspacesState<string>;
type Ev = WorkspacesEvent<string>;
const error = { code: "x", message: "boom" };
const loading = (requestId: number): St => ({ status: S.Loading, requestId });
const ready = (requestId: number, pending = false): St => ({ status: S.Ready, requestId, items: ["a"], pending });
const failed = (requestId: number): St => ({ status: S.Error, requestId, error });

const table: [string, St, Ev, St][] = [
  ["load from the start", initialWorkspaces<string>(), { kind: K.Load }, loading(1)],
  ["loaded with the current id", loading(1), { kind: K.Loaded, requestId: 1, items: ["a"] }, ready(1)],
  ["failed with the current id", loading(1), { kind: K.Failed, requestId: 1, error }, failed(1)],
  ["loaded with a stale id", loading(2), { kind: K.Loaded, requestId: 1, items: ["a"] }, loading(2)],
  ["failed with a stale id", loading(2), { kind: K.Failed, requestId: 1, error }, loading(2)],
  ["loaded when nothing is in flight", ready(2), { kind: K.Loaded, requestId: 2, items: ["b"] }, ready(2)],
  ["retry from error", failed(1), { kind: K.Retry }, loading(2)],
  ["retry from ready does nothing", ready(1), { kind: K.Retry }, ready(1)],
  ["refresh from ready keeps the items", ready(1), { kind: K.Refresh }, ready(2, true)],
  ["refresh answer replaces the items", ready(2, true), { kind: K.Loaded, requestId: 2, items: ["b"] }, { status: S.Ready, requestId: 2, items: ["b"], pending: false }],
  ["refresh failure goes to error", ready(2, true), { kind: K.Failed, requestId: 2, error }, failed(2)],
  ["old answer after a second refresh is ignored", ready(3, true), { kind: K.Loaded, requestId: 2, items: ["b"] }, ready(3, true)],
  ["refresh from error loads", failed(1), { kind: K.Refresh }, loading(2)],
];

test.each(table)("%s", (_name, state, event, expected) => {
  expect(reduceWorkspaces(state, event)).toEqual(expected);
});

test("items show while Ready (also refreshing) and not otherwise", () => {
  expect(workspacesItems(ready(1, true))).toEqual(["a"]);
  expect(workspacesItems(loading(1))).toEqual([]);
  expect(workspacesItems(failed(1))).toEqual([]);
});
