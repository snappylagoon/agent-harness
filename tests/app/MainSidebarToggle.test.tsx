import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "./Dom";

import { Sidebar, SidebarProvider } from "@agent-harness/app/components/ui/sidebar";
import { MainArea } from "@agent-harness/app/layout/MainArea";

afterEach(cleanup);

test("the routed header toggle and the existing shortcut share the sidebar state", () => {
  const view = render(<SidebarProvider><Sidebar collapsible="offcanvas" /><MainArea title="Search" fullBleed={false} outlet={<p>Results</p>} /></SidebarProvider>);
  const sidebar = view.container.querySelector('[data-slot="sidebar"]')!;
  fireEvent.click(view.getByRole("button", { name: "Toggle sidebar" }));
  expect(sidebar.getAttribute("data-state")).toBe("collapsed");
  fireEvent.keyDown(window, { key: "b", ctrlKey: true });
  expect(sidebar.getAttribute("data-state")).toBe("expanded");
});

test.each([[true, true], [false, false]])("the main surface is inert only while pending (%s)", (pending, inert) => {
  const view = render(<SidebarProvider><Sidebar collapsible="offcanvas" /><MainArea title="Search" fullBleed={false} outlet={<p>Results</p>} pending={pending} /></SidebarProvider>);
  expect(view.getByText("Results").closest("[inert]") !== null).toBe(inert);
});
