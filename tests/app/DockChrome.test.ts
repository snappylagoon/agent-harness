import "./DomRegister";
import { expect, test } from "bun:test";
import { applyDockDragRegions, prepareTabGhost } from "@agent-harness/app/features/layout/DockChrome";
import { WindowFrameKind } from "@agent-harness/app/features/shell/WindowFrame";

test("custom window chrome marks header containers without marking controls or pane contents", () => {
  const group = document.createElement("div");
  group.innerHTML = '<div class="dv-tabs-and-actions-container"><div class="dv-tabs-container"><div role="tab"><span>Chat</span></div></div><div class="dv-void-container"></div><button>Add</button></div><div data-pane-id="content"><div class="dv-tabs-and-actions-container">Nested pane header</div></div>';
  applyDockDragRegions(group, { kind: WindowFrameKind.Custom, maximized: false });
  expect([...group.querySelectorAll("[data-tauri-drag-region]")].map(node => node.className)).toEqual(["dv-tabs-and-actions-container", "dv-tabs-container", "dv-void-container"]);
  expect(group.querySelector('[role="tab"]')?.hasAttribute("data-tauri-drag-region")).toBe(false);
  expect(group.querySelector("button")?.hasAttribute("data-tauri-drag-region")).toBe(false);
  expect(group.querySelector("[data-pane-id]")?.hasAttribute("data-tauri-drag-region")).toBe(false);
  applyDockDragRegions(group, { kind: WindowFrameKind.Native });
  expect(group.querySelectorAll("[data-tauri-drag-region]")).toHaveLength(0);
});

test("the live ghost keeps its visible content without duplicate ids or focus targets", () => {
  const ghost = document.createElement("div");
  ghost.id = "source-tab";
  ghost.innerHTML = '<div id="source-label"><span>Chat title</span></div>';
  prepareTabGhost(ghost);
  expect(ghost.textContent).toBe("Chat title");
  expect(ghost.inert).toBe(true);
  expect(ghost.getAttribute("aria-hidden")).toBe("true");
  expect(ghost.id).toBe("");
  expect(ghost.querySelector("[id]")).toBeNull();
});
