import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { cleanup, fireEvent, render, waitFor } from "./Dom";

import { AppMenu } from "@agent-harness/app/features/shell/AppMenu";
import { StartupTitleBar, WindowControls, WindowControlsSpace } from "@agent-harness/app/features/shell/WindowControls";
import { resetWindowFrame } from "@agent-harness/app/features/shell/WindowFrameState";
import type { WindowApi } from "@agent-harness/app/native/WindowApi";

type Stub = WindowApi & { calls: string[]; resize(maximized: boolean): Promise<void>; unlistened: number };

function stub(options: { decorated?: boolean; maximized?: boolean } = {}): Stub {
  let maximized = options.maximized ?? false;
  let listener: (() => void) | null = null;
  const calls: string[] = [];
  const api: Stub = {
    calls,
    unlistened: 0,
    isDecorated: async () => options.decorated ?? false,
    isMaximized: async () => maximized,
    minimize: async () => { calls.push("minimize"); },
    toggleMaximize: async () => { calls.push("toggleMaximize"); maximized = !maximized; },
    close: async () => { calls.push("close"); },
    onResized: async (next) => { listener = next; return () => { api.unlistened += 1; listener = null; }; },
    quit: async () => { calls.push("quit"); },
    resize: async (next) => { maximized = next; await act(async () => { listener?.(); }); },
  };
  return api;
}

beforeEach(resetWindowFrame);
afterEach(cleanup);

test("startup keeps a draggable title and controls outside the drag target", async () => {
  const view = render(<StartupTitleBar api={stub()} />);
  const controls = await view.findByRole("group", { name: "Window controls" });
  expect(view.container.querySelector("[data-startup-title][data-tauri-drag-region]")).not.toBeNull();
  expect(controls.closest("[data-tauri-drag-region]")).toBeNull();
});

test("a window with no native frame draws Minimize, Maximize and Close", async () => {
  const view = render(<WindowControls api={stub()} />);
  const names = await waitFor(() => { const found = view.getAllByRole("button").map((button) => button.getAttribute("aria-label")); expect(found.length).toBe(3); return found; });
  expect(names).toEqual(["Minimize", "Maximize", "Close"]);
});

const presses: [string, string][] = [["Minimize", "minimize"], ["Maximize", "toggleMaximize"], ["Close", "close"]];

test.each(presses)("the %s button calls the window", async (label, call) => {
  const api = stub();
  const view = render(<WindowControls api={api} />);
  fireEvent.click(await view.findByRole("button", { name: label }));
  await waitFor(() => expect(api.calls).toEqual([call]));
});

test("the middle button is Restore while the window is maximized, and follows the resizes", async () => {
  const api = stub({ maximized: true });
  const view = render(<WindowControls api={api} />);
  await view.findByRole("button", { name: "Restore" });
  expect(view.queryByRole("button", { name: "Maximize" })).toBeNull();
  await api.resize(false);
  await view.findByRole("button", { name: "Maximize" });
  await api.resize(true);
  await view.findByRole("button", { name: "Restore" });
});

test("pressing Maximize switches the icon to Restore", async () => {
  const view = render(<WindowControls api={stub()} />);
  fireEvent.click(await view.findByRole("button", { name: "Maximize" }));
  await view.findByRole("button", { name: "Restore" });
});

test("a native frame, or no Tauri, draws nothing and reserves no room", async () => {
  const native = stub({ decorated: true });
  const withNative = render(<><WindowControls api={native} /><WindowControlsSpace /></>);
  await act(async () => { await Promise.resolve(); });
  expect(withNative.container.querySelector("[data-window-controls],[data-window-controls-space]")).toBeNull();
  cleanup();
  resetWindowFrame();
  const without = render(<><WindowControls api={null} /><WindowControlsSpace /><AppMenu api={null} /></>);
  expect(without.container.innerHTML).toBe("");
});

test("the reserved room is a drag area, only with the custom frame", async () => {
  const view = render(<><WindowControls api={stub()} /><WindowControlsSpace /></>);
  await view.findByRole("button", { name: "Close" });
  expect(view.container.querySelector("[data-window-controls-space]")?.getAttribute("data-tauri-drag-region")).toBe("");
  expect(view.container.querySelector("[data-window-controls] [data-tauri-drag-region]")).toBeNull();
});

test("leaving the page stops following the window", async () => {
  const api = stub();
  const view = render(<WindowControls api={api} />);
  await view.findByRole("button", { name: "Close" });
  view.unmount();
  expect(api.unlistened).toBe(1);
});

test("the app menu has Quit, which asks the app to quit", async () => {
  const api = stub();
  const quit = mock(api.quit);
  const view = render(<AppMenu api={{ ...api, quit }} />);
  fireEvent.click(view.getByRole("button", { name: "Application menu" }));
  fireEvent.click(await view.findByRole("menuitem", { name: "Quit Agent Harness" }));
  await waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
});
