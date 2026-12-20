import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone } from "./Dom";
import { act } from "react";
import { TabDragContext, TabDragPhase, TabPreview } from "@agent-harness/app/features/layout/TabPreview";

releaseDom();
afterEach(cleanup);

test("dragging closes an open preview without replacing the native drag source", async () => {
  const view = (phase: (typeof TabDragPhase)[keyof typeof TabDragPhase]) =>
    <TabDragContext.Provider value={phase}>
      <TabPreview paneId="test" pane={undefined} title="Example tab"><div data-testid="tab">Example tab</div></TabPreview>
    </TabDragContext.Provider>;
  const ui = render(view(TabDragPhase.Idle));
  const tab = ui.getByTestId("tab");
  fireEvent.mouseEnter(tab);
  fireEvent.mouseMove(tab);
  await waitFor(() => expect(document.querySelector('[data-slot="tab-preview"][data-open]')).not.toBeNull(), { timeout: 2000 });
  ui.rerender(view(TabDragPhase.Dragging));
  await waitUntilGone(() => document.querySelector('[data-slot="tab-preview"][data-open]'));
  expect(ui.getByTestId("tab")).toBe(tab);
  ui.rerender(view(TabDragPhase.Idle));
  expect(document.querySelector('[data-slot="tab-preview"][data-open]')).toBeNull();
});

test("a hover queued before a short drag cannot reopen after drop", async () => {
  const view = (phase: (typeof TabDragPhase)[keyof typeof TabDragPhase]) =>
    <TabDragContext.Provider value={phase}>
      <TabPreview paneId="test" pane={undefined} title="Example tab"><div data-testid="tab">Example tab</div></TabPreview>
    </TabDragContext.Provider>;
  const ui = render(view(TabDragPhase.Idle));
  const tab = ui.getByTestId("tab");
  fireEvent.mouseEnter(tab);
  fireEvent.mouseMove(tab);
  ui.rerender(view(TabDragPhase.Dragging));
  ui.rerender(view(TabDragPhase.Idle));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1000)); });
  expect(document.querySelector('[data-slot="tab-preview"][data-open]')).toBeNull();
  fireEvent.mouseLeave(tab);
  fireEvent.mouseEnter(tab);
  fireEvent.mouseMove(tab);
  await waitFor(() => expect(document.querySelector('[data-slot="tab-preview"][data-open]')).not.toBeNull(), { timeout: 2000 });
});
