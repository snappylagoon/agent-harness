import { describe, expect, test } from "bun:test";

import type { ReactNode } from "react";

import { cleanup, releaseDom, render } from "./Dom";

import type { BoardIssue } from "@agent-harness/app/features/board/Board";
import { CARD_SURFACE, CardFace, ColumnHeader, LabelChip, PriorityChip, StatusIcon } from "@agent-harness/app/features/board/BoardParts";
import { BOARD_STRIP_CLASS, CARD_CONTAIN, PRIORITY_BARS, labelDotColor, labelHue } from "@agent-harness/app/features/board/BoardStyle";

// The card look: the label colour rule and the chips, on fixture data (the markup of one render).

releaseDom();
const renderToStaticMarkup = (ui: ReactNode): string => {
  const html = render(ui).container.innerHTML;
  cleanup();
  return html;
};

const issue = (over: Partial<BoardIssue> = {}): BoardIssue =>
  ({ id: "i1", number: 5, title: "Fix the cart", state: "open", closeReason: null, assigneeKind: null, assigneeRef: null, position: 0, parentId: null, labels: [], links: [], updatedAt: "t", ...over }) as BoardIssue;

describe("label colour", () => {
  test("the same text gives the same hue, whatever the case or outer spaces", () => {
    expect(labelHue("MVP")).toBe(labelHue(" mvp "));
  });
  test("a hue is a whole number from 0 to 359", () => {
    for (const label of ["MVP", "POST-MVP", "Redirection", "Security/Data", "Payments", "", "日本語"]) {
      const hue = labelHue(label);
      expect(Number.isInteger(hue) && hue >= 0 && hue < 360).toBe(true);
    }
  });
  test("different labels mostly differ", () => {
    expect(new Set(["MVP", "POST-MVP", "UX", "Payments", "Integration"].map(labelHue)).size).toBeGreaterThan(3);
  });
});

describe("board chips", () => {
  test.each(Object.entries(PRIORITY_BARS))("priority %s fills %i bars", (priority, bars) => {
    const html = renderToStaticMarkup(<PriorityChip priority={priority as keyof typeof PRIORITY_BARS} />);
    expect(html.match(/opacity="1"/g)?.length ?? 0).toBe(bars);
  });

  test("a label chip shows its text; its dot colour is the hue of the text", () => {
    const html = renderToStaticMarkup(<LabelChip label="Payments" />);
    expect(html).toContain("Payments");
    expect(labelDotColor("Payments")).toBe(`oklch(0.68 0.16 ${labelHue("Payments")})`);
  });

  test.each([["open"], ["in_progress"], ["in_review"], ["closed"]] as const)("the state %s has an icon", (state) => {
    expect(renderToStaticMarkup(<StatusIcon state={state} />)).toContain("<svg");
  });

  test("the column header shows the name and the count, and the add button only when given", () => {
    const plain = renderToStaticMarkup(<ColumnHeader state="open" label="Open" count={22} />);
    expect(plain).toContain("Open");
    expect(plain).toContain(">22<");
    expect(plain).not.toContain("<button");
    expect(renderToStaticMarkup(<ColumnHeader state="open" label="Open" count={1} onAdd={() => undefined} />)).toContain("Add a task to Open");
  });

  test("a card with no priority and no labels has no chip row", () => {
    expect(renderToStaticMarkup(<CardFace issue={issue()} />)).not.toContain("board-chips");
  });

  test("a card with a priority and labels shows both", () => {
    const html = renderToStaticMarkup(<CardFace issue={issue({ labels: ["MVP", "UX"] })} priority="high" />);
    expect(html).toContain("#5");
    expect(html).toContain("board-priority");
    expect(html.match(/data-slot="board-label"/g)).toHaveLength(2);
  });

  test("a done card has a muted title", () => {
    expect(renderToStaticMarkup(<CardFace issue={issue({ state: "closed", closeReason: "completed" })} />)).toContain("text-muted-foreground\" style");
  });
});

describe("board strip and card containment", () => {
  test.each(["snap-x", "data-dragging:snap-none", "[[data-resizing]_&]:snap-none", "overflow-x-scroll", "scrollbar-gutter-stable"])("the strip carries %s", (cls) => {
    expect(BOARD_STRIP_CLASS.split(" ")).toContain(cls);
  });
  test.each(["contain-layout", "contain-style", "[content-visibility:auto]", "[contain-intrinsic-size:auto_6.5rem]"])("a card carries %s", (cls) => {
    expect(CARD_CONTAIN.split(" ")).toContain(cls);
  });
  test("the shared card surface (ghost and overlay) stays uncontained", () => {
    expect(CARD_SURFACE).not.toContain("content-visibility");
    expect(CARD_SURFACE).not.toContain("contain-");
  });
});
