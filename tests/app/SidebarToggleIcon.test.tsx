import { afterEach, expect, test } from "bun:test";

import { SidebarSide, SidebarToggleIcon, sidebarWidthMotion } from "@agent-harness/app/components/SidebarToggleIcon";
import { Sidebar, SidebarProvider } from "@agent-harness/app/components/ui/sidebar";
import { MainArea } from "@agent-harness/app/layout/MainArea";

import { cleanup, fireEvent, render } from "./Dom";

afterEach(cleanup);

// The toggle icon is one square with ONE inner bar: closed it is a thin line on its side, open it widens to both sides into a thick bar.
test.each([
  [SidebarSide.Left, true, "6.5", true],
  [SidebarSide.Left, false, "6.5", false],
  [SidebarSide.Right, true, "15.5", true],
  [SidebarSide.Right, false, "15.5", false],
])("%s sidebar, open=%p draws the bar at x=%s, widened: %p", (side, open, x, widened) => {
  const view = render(<SidebarToggleIcon side={side} open={open} />);
  const bar = view.container.querySelectorAll("svg rect")[1]!;
  expect(bar.getAttribute("x")).toBe(x);
  expect([...bar.classList].some((name) => name.includes("scale-x"))).toBe(widened);
});

test("the left toggle moves its bar with the sidebar state", () => {
  const view = render(<SidebarProvider><Sidebar collapsible="offcanvas" /><MainArea title="Search" fullBleed={false} outlet={<p>Results</p>} /></SidebarProvider>);
  const icon = (): string | null => view.getByRole("button", { name: "Toggle sidebar" }).querySelector("svg")!.getAttribute("data-open");
  expect(icon()).toBe("true");
  fireEvent.click(view.getByRole("button", { name: "Toggle sidebar" }));
  expect(icon()).toBe("false");
});

test("the width motion uses the sidebar tokens and honours reduced motion", () => {
  expect(sidebarWidthMotion(true)).toContain("duration-(--sidebar-open-duration)");
  expect(sidebarWidthMotion(false)).toContain("duration-(--sidebar-close-duration)");
  expect(sidebarWidthMotion(true)).toContain("motion-reduce:transition-none");
});
