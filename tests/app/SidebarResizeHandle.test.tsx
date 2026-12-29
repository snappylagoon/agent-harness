import { afterEach, expect, test } from "bun:test";

import { ShellFrame } from "@agent-harness/app/layout/ShellFrame";
import { cleanup, fireEvent, render } from "./Dom";

afterEach(() => { cleanup(); window.localStorage.clear(); });

const rail = (): HTMLElement => document.querySelector<HTMLElement>("[data-resize-handle=left]")!;
const mount = () => render(<ShellFrame left={<p>Sessions</p>} main={<main>Content</main>} right={null} />);
const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

test("hover geometry does not require a press, and the shell anchors both widths to the same edge", () => {
  mount();
  const classes = rail().classList;
  expect(classes.contains("w-[2px]")).toBe(true);
  expect(classes.contains("hover:w-4")).toBe(true);
  expect(classes.contains("group-data-[side=left]:right-0")).toBe(true);
  expect(classes.contains("group-data-[side=left]:-right-4")).toBe(false);
  expect(document.querySelector("[data-resizing]")).toBeNull();
});

test.each(["Escape", "pointercancel", "lostpointercapture"])("%s cancels a captured shell resize and restores the idle session", async (end) => {
  mount();
  const target = rail();
  const captures: string[] = [];
  target.setPointerCapture = () => { captures.push("capture"); };
  target.releasePointerCapture = () => { captures.push("release"); };
  fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: 256 });
  fireEvent.pointerMove(target, { pointerId: 1, clientX: 400 });
  await frame();
  expect(target.getAttribute("aria-valuenow")).toBe("400");
  if (end === "Escape") fireEvent.keyDown(window, { key: end });
  else target.dispatchEvent(new PointerEvent(end, { bubbles: true, pointerId: 1 }));
  await frame();
  expect(target.getAttribute("aria-valuenow")).toBe("256");
  expect(captures).toEqual(["capture", "release"]);
  expect(document.querySelector("[data-slot=resize-drag-overlay], [data-resizing]")).toBeNull();
});

test("keyboard resizing and double click reset remain available on the narrow shell rail", () => {
  mount();
  fireEvent.keyDown(rail(), { key: "ArrowRight" });
  expect(rail().getAttribute("aria-valuenow")).toBe("272");
  fireEvent.doubleClick(rail());
  expect(rail().getAttribute("aria-valuenow")).toBe("256");
});
