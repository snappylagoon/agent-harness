import { expect, test } from "bun:test";

import { INITIAL_WINDOW_FRAME, WindowButton, WindowFrameEventKind, WindowFrameKind, dragRegionProps, reduceWindowFrame, windowButtons } from "@agent-harness/app/features/shell/WindowFrame";
import type { WindowFrame, WindowFrameEvent } from "@agent-harness/app/features/shell/WindowFrame";

const native: WindowFrame = { kind: WindowFrameKind.Native };
const custom = (maximized: boolean): WindowFrame => ({ kind: WindowFrameKind.Custom, maximized });
const probed = (decorated: boolean, maximized = false): WindowFrameEvent => ({ kind: WindowFrameEventKind.Probed, decorated, maximized });
const resized = (maximized: boolean): WindowFrameEvent => ({ kind: WindowFrameEventKind.Resized, maximized });
const failed: WindowFrameEvent = { kind: WindowFrameEventKind.ProbeFailed };

const transitions: [string, WindowFrame, WindowFrameEvent, WindowFrame][] = [
  ["probe: no native frame", INITIAL_WINDOW_FRAME, probed(false), custom(false)],
  ["probe: no native frame, already maximized", INITIAL_WINDOW_FRAME, probed(false, true), custom(true)],
  ["probe: native frame", INITIAL_WINDOW_FRAME, probed(true), native],
  ["probe fails", INITIAL_WINDOW_FRAME, failed, native],
  ["maximize", custom(false), resized(true), custom(true)],
  ["restore", custom(true), resized(false), custom(false)],
  ["resize that keeps the state", custom(false), resized(false), custom(false)],
  ["stale resize before the probe", INITIAL_WINDOW_FRAME, resized(true), INITIAL_WINDOW_FRAME],
  ["stale resize on a native frame", native, resized(true), native],
  ["second probe is ignored", custom(false), probed(true), custom(false)],
  ["late failure is ignored", custom(true), failed, custom(true)],
];

test.each(transitions)("window frame: %s", (_name, from, event, to) => {
  expect(reduceWindowFrame(from, event)).toEqual(to);
});

test("an unchanged resize keeps the same object (no re-render)", () => {
  const frame = custom(true);
  expect(reduceWindowFrame(frame, resized(true))).toBe(frame);
});

const buttons: [string, WindowFrame, readonly WindowButton[]][] = [
  ["custom, normal", custom(false), [WindowButton.Minimize, WindowButton.Maximize, WindowButton.Close]],
  ["custom, maximized", custom(true), [WindowButton.Minimize, WindowButton.Restore, WindowButton.Close]],
  ["native", native, []],
  ["probing", INITIAL_WINDOW_FRAME, []],
];

test.each(buttons)("window buttons: %s", (_name, frame, expected) => {
  expect(windowButtons(frame)).toEqual(expected);
});

const regions: [string, WindowFrame, "self" | "deep", Record<string, string>][] = [
  ["custom, self", custom(false), "self", { "data-tauri-drag-region": "" }],
  ["custom, deep", custom(true), "deep", { "data-tauri-drag-region": "deep" }],
  ["native", native, "self", {}],
  ["probing", INITIAL_WINDOW_FRAME, "deep", {}],
];

test.each(regions)("drag region: %s", (_name, frame, reach, expected) => {
  expect(dragRegionProps(frame, reach)).toEqual(expected);
});
