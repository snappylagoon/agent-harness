import { describe, expect, test } from "bun:test";

import {
  FolderPickerEventKind as E,
  FolderPickerPhase as P,
  filterSharedFolders,
  folderPickerReducer,
  initialPickerState,
  pickerItems,
  showPickerList,
  type FolderPickerEvent,
  type FolderPickerState,
  type SharedFolderItem,
} from "@agent-harness/app/features/settings/FolderPickerState";

const X: SharedFolderItem = { path: String.raw`C:\Demo\Shared`, projects: [{ id: "a", name: "Shop" }, { id: "b", name: "Docs" }] };
const loading = initialPickerState("c");
const ready: FolderPickerState = { phase: P.Ready, items: [X] };
const picked: FolderPickerState = { phase: P.Picked, items: [X], path: X.path };

describe("folder picker transitions", () => {
  const table: [string, FolderPickerState, FolderPickerEvent, FolderPickerState][] = [
    ["list ok", loading, { kind: E.ListOk, items: [X], requestId: "c" }, ready],
    ["list error", loading, { kind: E.ListError, message: "no", requestId: "c" }, { phase: P.Failed, message: "no" }],
    ["stale list ok", loading, { kind: E.ListOk, items: [X], requestId: "old" }, loading],
    ["stale list error", loading, { kind: E.ListError, message: "no", requestId: "old" }, loading],
    ["list ok when ready", ready, { kind: E.ListOk, items: [], requestId: "c" }, ready],
    ["pick", ready, { kind: E.Pick, path: X.path }, picked],
    ["pick again", picked, { kind: E.Pick, path: "D:\\y" }, { phase: P.Picked, items: [X], path: "D:\\y" }],
    ["pick while loading", loading, { kind: E.Pick, path: X.path }, loading],
    ["edit to other text", picked, { kind: E.EditPath, path: "C:\\Dem" }, ready],
    ["edit to the same text", picked, { kind: E.EditPath, path: X.path }, picked],
    ["typing when ready", ready, { kind: E.EditPath, path: "abc" }, ready],
    ["typing when failed", { phase: P.Failed, message: "no" }, { kind: E.EditPath, path: "abc" }, { phase: P.Failed, message: "no" }],
    ["add ok", picked, { kind: E.AddOk }, { phase: P.Closed }],
    ["add ok when ready", ready, { kind: E.AddOk }, ready],
    ["add error", picked, { kind: E.AddError, message: "bad" }, { ...picked, error: "bad" }],
    ["add error when ready", ready, { kind: E.AddError, message: "bad" }, ready],
    ["anything when closed", { phase: P.Closed }, { kind: E.Pick, path: "x" }, { phase: P.Closed }],
  ];
  test.each(table)("%s", (_name, from, event, to) => {
    expect(folderPickerReducer(from, event)).toEqual(to);
  });
});

describe("folder picker view", () => {
  test("the list shows only with items", () => {
    expect([loading, ready, picked, { phase: P.Ready, items: [] }, { phase: P.Failed, message: "x" }, { phase: P.Closed }].map((state) => showPickerList(state as FolderPickerState))).toEqual([false, true, true, false, false, false]);
    expect(pickerItems(picked)).toEqual([X]);
  });

  test.each([
    ["", 1],
    ["shared", 1],
    ["DOCS", 1],
    ["nothing", 0],
  ])("search %p keeps %p row(s)", (text, count) => {
    expect(filterSharedFolders([X], text)).toHaveLength(count);
  });
});
