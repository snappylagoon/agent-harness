import { afterEach, describe, expect, mock, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { DetailDialog } from "@agent-harness/app/features/inspect/DetailDialog";
import { ScrollPages } from "@agent-harness/app/features/settings/ScrollPages";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@agent-harness/app/components/ui/table";
import { fadeMask } from "@agent-harness/app/lib/ScrollEdges";

// The shared pieces of the settings collections (docs/APP.md, "Settings collections"). happy-dom has no layout: these assert the contract (classes, data hooks, masks), not the pixels.

releaseDom();
const maskOf = (...args: Parameters<typeof fadeMask>): string => fadeMask(...args) ?? "";
afterEach(() => cleanup());

/** A layout for the boxes: `scrollHeight`, `clientHeight` and `scrollTop` of every element, and the height of a header cell (stuck at the top of the box unless `stuck` is false). */
function withLayout(metrics: { scrollHeight: number; clientHeight: number; scrollTop: number; header?: number; stuck?: boolean }, run: () => Promise<void>): Promise<void> {
  const define = (name: string, value: (box: HTMLElement) => number) => Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get(this: HTMLElement) { return value(this); } });
  define("scrollHeight", () => metrics.scrollHeight);
  define("clientHeight", () => metrics.clientHeight);
  define("scrollTop", () => metrics.scrollTop);
  // the box starts at y 0; a header cell is stuck at its top (y 0) while `stuck`, and scrolled away above it otherwise
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const height = this.tagName === "TH" ? (metrics.header ?? 0) : 0;
    const top = this.tagName === "TH" && metrics.stuck === false ? -500 : 0;
    return { x: 0, y: top, top, left: 0, right: 0, width: 0, height, bottom: top + height, toJSON: () => ({}) } as DOMRect;
  };
  return run().finally(() => {
    Element.prototype.getBoundingClientRect = rect;
    for (const name of ["scrollHeight", "clientHeight", "scrollTop"]) {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    }
  });
}

const list = (
  <ScrollPages items={[1, 2]} resetKey="">
    {(visible) => (
      <Table aria-label="things">
        <TableHeader><TableRow><TableHead>Name</TableHead></TableRow></TableHeader>
        <TableBody>{visible.map((item) => <TableRow key={item}><TableCell>{item}</TableCell></TableRow>)}</TableBody>
      </Table>
    )}
  </ScrollPages>
);

describe("a table inside ScrollPages", () => {
  test.each([
    ["the table wrapper is not an overflow box", "[&_[data-slot=table-container]]:overflow-visible"],
    ["the header cells stick at the top", "[&_[data-slot=table-header]_th]:sticky"],
    ["...with no offset", "[&_[data-slot=table-header]_th]:top-0"],
    ["...above the rows", "[&_[data-slot=table-header]_th]:z-10"],
    ["...and are opaque", "[&_[data-slot=table-header]_th]:bg-background"],
    ["a line shows under them while scrolled", "data-[scrolled]:[&_[data-slot=table-header]_th]:shadow-"],
  ])("%s", (_what, className) => {
    const box = render(list).container.querySelector("[data-slot=scroll-pages]")!;
    expect(box.className).toContain(className);
  });

  test("the fade mask is on the viewport only, not on the frame that also holds the scrollbar", async () => {
    await withLayout({ scrollHeight: 1000, clientHeight: 400, scrollTop: 300, header: 40 }, async () => {
      const box = render(list).container.querySelector<HTMLElement>("[data-slot=scroll-pages]")!;
      await waitFor(() => expect(box.style.maskImage).not.toBe(""));
      const frame = box.closest("[data-slot=scroll-area]")!;
      expect(box.parentElement).toBe(frame);
      expect(box.querySelector("[data-slot=scroll-area-scrollbar]")).toBeNull();
      expect(frame.hasAttribute("style") && frame.style.maskImage !== "").toBe(false);
    });
  });

  test("a Table outside ScrollPages keeps its own wrapper", () => {
    const view = render(<Table><TableBody /></Table>);
    expect(view.container.querySelector("[data-slot=table-container]")!.className).toContain("overflow-x-auto");
    expect(view.container.querySelector("[data-slot=scroll-pages]")).toBeNull();
  });

  test("the box fades only the edges that have more content, the top one below the header", async () => {
    await withLayout({ scrollHeight: 1000, clientHeight: 400, scrollTop: 0, header: 40 }, async () => {
      const box = render(list).container.querySelector<HTMLElement>("[data-slot=scroll-pages]")!;
      await waitFor(() => expect(box.hasAttribute("data-fade-bottom")).toBe(true));
      expect(box.hasAttribute("data-fade-top")).toBe(false);
      expect(box.style.maskImage).toBe(maskOf({ top: false, bottom: true }));
    });
    await withLayout({ scrollHeight: 1000, clientHeight: 400, scrollTop: 300, header: 40 }, async () => {
      const box = render(list).container.querySelector<HTMLElement>("[data-slot=scroll-pages]")!;
      await waitFor(() => expect(box.hasAttribute("data-fade-top")).toBe(true));
      await waitFor(() => expect(box.style.maskImage).toBe(maskOf({ top: true, bottom: true }, 24, 40)));
      expect(box.hasAttribute("data-scrolled")).toBe(true);
    });
  });

  test("a header that is not stuck at the top takes no inset: the fade starts at the top edge", async () => {
    await withLayout({ scrollHeight: 1000, clientHeight: 400, scrollTop: 300, header: 40, stuck: false }, async () => {
      const box = render(list).container.querySelector<HTMLElement>("[data-slot=scroll-pages]")!;
      await waitFor(() => expect(box.style.maskImage).toBe(maskOf({ top: true, bottom: true }, 24, 0)));
    });
  });

  test("a box that fits its content has no fade", async () => {
    await withLayout({ scrollHeight: 300, clientHeight: 400, scrollTop: 0 }, async () => {
      const box = render(list).container.querySelector<HTMLElement>("[data-slot=scroll-pages]")!;
      await Promise.resolve();
      expect(box.style.maskImage).toBe("");
    });
  });
});

describe("fadeMask with an inset", () => {
  test.each<[what: string, top: boolean, bottom: boolean, inset: number, expected: string | undefined]>([
    ["no edge", false, false, 40, undefined],
    ["no inset is the plain fade", true, false, 0, "linear-gradient(to bottom, transparent, #000 24px, #000, #000)"],
    ["the inset stays visible and the fade starts below it", true, false, 40, "linear-gradient(to bottom, #000 0px, #000 40px, transparent 40px, #000 64px, #000, #000)"],
    ["a bottom edge ignores the inset", false, true, 40, "linear-gradient(to bottom, #000, #000, #000 calc(100% - 24px), transparent)"],
  ])("%s", (_what, top, bottom, inset, expected) => {
    expect(fadeMask({ top, bottom }, 24, inset)).toBe(expected);
  });
});

describe("DetailDialog", () => {
  const show = (props: Partial<Parameters<typeof DetailDialog>[0]> = {}) =>
    render(
      <DetailDialog
        open
        onOpenChange={() => undefined}
        title="C:\Demo\Shop"
        description="A folder"
        badges={<span>Ask</span>}
        fields={[{ label: "Path", value: "C:\\Demo\\Shop", mono: true, copy: true, wide: true }, { label: "Access", value: "Ask" }]}
        blocks={[{ label: "Notes", text: "line one\nline two", language: "text" }]}
        actions={<button type="button">Do it</button>}
        {...props}
      />,
    );
  const dialog = () => within(document.body).getByRole("dialog", { name: "C:\\Demo\\Shop" });

  test("shows the fields as label and value, the blocks as text, and the actions", async () => {
    show();
    await waitFor(() => dialog());
    const body = within(dialog());
    expect(body.getByText("Path").tagName).toBe("DT");
    expect(body.getByText("Access").nextElementSibling!.textContent).toBe("Ask");
    expect(body.getByText(/line one/).tagName).toBe("PRE");
    expect(body.getByRole("button", { name: "Do it" })).toBeTruthy();
    expect(body.getByRole("button", { name: "Copy Path" })).toBeTruthy();
  });

  test("the body scrolls inside the dialog and fades the edge that has more", async () => {
    await withLayout({ scrollHeight: 900, clientHeight: 300, scrollTop: 0 }, async () => {
      show();
      const body = await waitFor(() => dialog().querySelector<HTMLElement>("[data-slot=detail-body]")!);
      expect(body.className).toContain("overflow-y-auto");
      expect(dialog().className).toContain("max-h-[85vh]");
      await waitFor(() => expect(body.style.maskImage).toBe(maskOf({ top: false, bottom: true })));
    });
  });

  test.each<[how: string, close: (dialog: HTMLElement) => void]>([
    ["the Close button", (box) => {
      const close = within(box).getByRole("button", { name: "Close" });
      for (const type of ["pointerDown", "mouseDown", "pointerUp", "mouseUp", "click"] as const) {
        fireEvent[type](close);
      }
    }],
    ["Escape", (box) => fireEvent.keyDown(box, { key: "Escape" })],
  ])("%s asks to close", async (_how, close) => {
    const onOpenChange = mock((..._args: unknown[]) => undefined);
    show({ onOpenChange });
    await waitFor(() => dialog());
    close(dialog());
    await waitFor(() => expect(onOpenChange.mock.calls.map((call) => call[0])).toEqual([false]));
  });
});
