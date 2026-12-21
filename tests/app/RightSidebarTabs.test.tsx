import { afterEach, expect, test } from "bun:test";

import { RightSidebarTabs } from "@agent-harness/app/features/surfaces/RightSidebarTabs";
import { TooltipGroup } from "@agent-harness/app/features/sidebar/Tip";
import { cleanup, render, releaseDom } from "./Dom";

releaseDom();
afterEach(cleanup);

const tabs = [{ id: "files", label: "Files" }, { id: "history", label: "Git history" }];
const overflowButton = "More right sidebar tabs";

test.each([
  { width: 100, overflow: false },
  { width: 99, overflow: true },
])("the right sidebar shows the overflow trigger only when its tabs exceed $width px", ({ width, overflow }) => {
  const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
  const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")!;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.parentElement?.getAttribute("data-slot") === "right-sidebar-tabs" ? 100 : offset.get!.call(this); } });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.firstElementChild?.getAttribute("data-slot") === "right-sidebar-tabs" ? width : client.get!.call(this); } });
  try {
    const view = render(<TooltipGroup><RightSidebarTabs tabs={tabs} activeId="files" onSelect={() => {}} /></TooltipGroup>);
    expect(view.queryByRole("button", { name: overflowButton }) !== null).toBe(overflow);
  } finally {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", offset);
    Object.defineProperty(HTMLElement.prototype, "clientWidth", client);
  }
});
