import { describe, expect, test } from "bun:test";

import { ViewerEventKind as E, ViewerStatus as S, canRetry, initialViewer, isLoading, readyFile, viewerPath, viewerReducer } from "@agent-harness/app/features/viewer/ViewerState";
import type { ViewerEvent, ViewerFile, ViewerState } from "@agent-harness/app/features/viewer/ViewerState";

const file = (path: string): ViewerFile => ({ path, content: "x", size: 1, mtimeMs: 1, truncated: false, encoding: "utf-8" });
const run = (events: ViewerEvent[], from: ViewerState = initialViewer): ViewerState => events.reduce(viewerReducer, from);
const open = (path: string, requestId: string): ViewerEvent => ({ type: E.Open, path, requestId });

const loading = run([open("/a.ts", "r1")]);
const ready = run([{ type: E.Loaded, requestId: "r1", file: file("/a.ts") }], loading);
const error = run([{ type: E.Failed, requestId: "r1", reason: "not_found" }], loading);

describe("the viewer reducer", () => {
  test.each<[string, ViewerState, ViewerEvent[], (next: ViewerState) => unknown, unknown]>([
    ["Idle + Open starts loading", initialViewer, [open("/a.ts", "r1")], (s) => s, { status: S.Loading, path: "/a.ts", requestId: "r1" }],
    ["Loading + Loaded with the matching id is ready", loading, [{ type: E.Loaded, requestId: "r1", file: file("/a.ts") }], (s) => [s.status, readyFile(s)?.path], [S.Ready, "/a.ts"]],
    ["Loading + Loaded with a stale id is the same object", loading, [{ type: E.Loaded, requestId: "old", file: file("/a.ts") }], (s) => s === loading, true],
    ["Loading + Failed with the matching id keeps the reason", loading, [{ type: E.Failed, requestId: "r1", reason: "file_too_large" }], (s) => s, { status: S.Error, path: "/a.ts", reason: "file_too_large" }],
    ["Loading + Failed with a stale id is the same object", loading, [{ type: E.Failed, requestId: "old", reason: "x" }], (s) => s === loading, true],
    ["Loading + Close is idle", loading, [{ type: E.Close }], (s) => s.status, S.Idle],
    ["Loading + Open(other) then the old Loaded is ignored", loading, [open("/b.ts", "r2"), { type: E.Loaded, requestId: "r1", file: file("/a.ts") }], (s) => [s.status, viewerPath(s)], [S.Loading, "/b.ts"]],
    ["Loading + Open(other) then the new Loaded applies", loading, [open("/b.ts", "r2"), { type: E.Loaded, requestId: "r2", file: file("/b.ts") }], (s) => [s.status, viewerPath(s)], [S.Ready, "/b.ts"]],
    ["Ready + Open(other) starts loading", ready, [open("/b.ts", "r2")], (s) => s, { status: S.Loading, path: "/b.ts", requestId: "r2" }],
    ["Ready + Close is idle", ready, [{ type: E.Close }], (s) => s.status, S.Idle],
    ["Ready + Loaded is ignored", ready, [{ type: E.Loaded, requestId: "r1", file: file("/z") }], (s) => s === ready, true],
    ["Error + Retry loads the same path with a new id", error, [{ type: E.Retry, requestId: "r2" }], (s) => s, { status: S.Loading, path: "/a.ts", requestId: "r2" }],
    ["Retry in Ready changes nothing", ready, [{ type: E.Retry, requestId: "r2" }], (s) => s === ready, true],
    ["Retry in Idle changes nothing", initialViewer, [{ type: E.Retry, requestId: "r2" }], (s) => s === initialViewer, true],
    ["Error + Open(other) starts loading", error, [open("/b.ts", "r2")], (s) => [s.status, viewerPath(s)], [S.Loading, "/b.ts"]],
    ["Error + Close is idle", error, [{ type: E.Close }], (s) => s.status, S.Idle],
    ["Close while Idle is the same object", initialViewer, [{ type: E.Close }], (s) => s === initialViewer, true],
  ])("%s", (_name, from, events, pick, expected) => {
    expect(pick(run(events, from))).toEqual(expected);
  });
});

describe("the viewer selectors", () => {
  test.each<[string, ViewerState, [boolean, boolean, string | null, string | null]]>([
    ["idle", initialViewer, [false, false, null, null]],
    ["loading", loading, [true, false, "/a.ts", null]],
    ["ready", ready, [false, false, "/a.ts", "/a.ts"]],
    ["error", error, [false, true, "/a.ts", null]],
  ])("%s", (_name, state, [loadingFlag, retry, path, filePath]) => {
    expect([isLoading(state), canRetry(state), viewerPath(state), readyFile(state)?.path ?? null]).toEqual([loadingFlag, retry, path, filePath]);
  });
});
