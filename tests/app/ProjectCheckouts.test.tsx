import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";

import axe from "axe-core";
import { afterEach, describe, expect, test } from "bun:test";

import { TooltipProvider } from "@agent-harness/app/components/ui/tooltip";
import { CheckoutDisplay, CheckoutSummary, checkoutDisplayOf, type Checkout } from "@agent-harness/app/features/workspaces/ProjectCheckouts";

releaseDom();
afterEach(() => { cleanup(); });

const CHECKOUT: Checkout = {
  workspace: "fix-uow-leak",
  branches: ["fix/uow-leak"],
  worktrees: [String.raw`C:\Work\agent-harness-worktrees\fix-uow-leak`],
};

describe("checkout summary display", () => {
  test.each([
    ["zero container width keeps full labels", 0, 180, CheckoutDisplay.Full],
    ["enough width shows full labels", 220, 180, CheckoutDisplay.Full],
    ["sub-pixel rounding tolerance keeps full labels", 180, 180.4, CheckoutDisplay.Full],
    ["narrower than needed switches to icons only", 96, 180, CheckoutDisplay.IconsOnly],
  ] as const)("%s", (_name, available, needed, expected) => {
    expect(checkoutDisplayOf(available, needed)).toBe(expected);
  });

  test("collapses workspace, worktree, and branch labels to icons and opens a bottom tooltip on hover when space is tight", async () => {
    let historyCalls = 0;
    const measure = () => ({ available: 72, needed: 220 });
    const view = render(
      <TooltipProvider delay={0}>
        <CheckoutSummary checkout={CHECKOUT} branchLast onHistory={() => { historyCalls += 1; }} measure={measure} />
      </TooltipProvider>,
    );
    const summary = view.container.querySelector<HTMLElement>('[data-slot="project-checkout"]')!;
    expect(summary.getAttribute("data-display")).toBe(CheckoutDisplay.IconsOnly);
    expect(summary.getAttribute("data-slot")).toBe("project-checkout");

    const branchButton = view.getByRole("button", { name: "Open Git history: fix/uow-leak" });
    const worktreeButton = view.getByRole("button", { name: `Open worktree folder: ${CHECKOUT.worktrees[0]}` });
    expect(branchButton.textContent).toBe("");
    expect(worktreeButton.textContent).toBe("");
    expect(summary.querySelector("svg.lucide-monitor")).not.toBeNull();
    expect(summary.querySelector("svg.lucide-git-fork")).not.toBeNull();
    expect(summary.querySelector("svg.lucide-git-branch")).not.toBeNull();

    const triggers = view.container.querySelectorAll<HTMLElement>('[data-slot="tooltip-trigger"]');
    expect(triggers).toHaveLength(1);
    const trigger = triggers[0]!;
    expect(trigger.contains(summary)).toBe(true);
    fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
    fireEvent.mouseEnter(trigger);
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    fireEvent.mouseMove(trigger);

    const tip = await waitFor(() => {
      const found = document.body.querySelector<HTMLElement>('[data-slot="tooltip-content"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(tip.getAttribute("data-side")).toBe("bottom");
    expect(tip.textContent).toBe(`Workspace: fix-uow-leak\nBranch: fix/uow-leak\nWorktree: ${CHECKOUT.worktrees[0]}`);

    fireEvent.click(branchButton);
    expect(historyCalls).toBe(1);

    const results = await axe.run(view.container, { runOnly: ["wcag2a", "wcag2aa"] });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});
