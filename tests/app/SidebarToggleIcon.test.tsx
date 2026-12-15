import { afterEach, expect, test } from "bun:test";

import { SidebarSide, SidebarToggleIcon, sidebarWidthMotion } from "@agent-harness/app/components/SidebarToggleIcon";
import { Sidebar, SidebarProvider } from "@agent-harness/app/components/ui/sidebar";
import { MainArea } from "@agent-harness/app/layout/MainArea";

import { cleanup, fireEvent, render } from "./Dom";

afterEach(cleanup);

// The toggle icon follows the open state: closed shows the panel icon with a chevron toward where it opens, open shows the plain panel icon.
test.each([
  [SidebarSide.Left, true, "lucide-panel-left"],
  [SidebarSide.Left, false, "lucide-panel-left-open"],
  [SidebarSide.Right, true, "lucide-panel-right"],
  [SidebarSide.Right, false, "lucide-panel-right-open"],
])("%s sidebar, open=%p draws %s", (side, open, expected) => {
  const view = render(<SidebarToggleIcon side={side} open={open} />);
  expect([...view.container.querySelector("svg")!.classList]).toContain(expected);
});

test("the left toggle changes its icon with the sidebar state", () => {
  const view = render(<SidebarProvider><Sidebar collapsible="offcanvas" /><MainArea title="Search" fullBleed={false} outlet={<p>Results</p>} /></SidebarProvider>);
  const icon = (): string[] => [...view.getByRole("button", { name: "Toggle sidebar" }).querySelector("svg")!.classList];
  expect(icon()).toContain("lucide-panel-left");
  fireEvent.click(view.getByRole("button", { name: "Toggle sidebar" }));
  expect(icon()).toContain("lucide-panel-left-open");
});

test("the width motion uses the sidebar tokens and honours reduced motion", () => {
  expect(sidebarWidthMotion(true)).toContain("duration-(--sidebar-open-duration)");
  expect(sidebarWidthMotion(false)).toContain("duration-(--sidebar-close-duration)");
  expect(sidebarWidthMotion(true)).toContain("motion-reduce:transition-none");
});
