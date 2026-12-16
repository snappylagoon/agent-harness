import { afterEach, describe, expect, mock, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, render } from "./Dom";

import { CollectionCard } from "@agent-harness/app/features/settings/CollectionGrid";
import { rowActivates } from "@agent-harness/app/features/settings/RowActivation";
import { Table, TableBody, TableCell, TableRow } from "@agent-harness/app/components/ui/table";

// When a click on a row or card opens it (docs/APP.md, "Settings collections"): the guard, then the two components that use it.

releaseDom();
// The rows are written straight into `document.body` (not through render), so `cleanup` does not remove them: empty the body, or the next file in the process finds a stray button.
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const ROW = `<div id="row">
  <span id="plain">cell</span>
  <a id="link" href="#x">name</a>
  <button id="button"><svg id="icon"><path id="path" /></svg></button>
  <select id="select"><option>a</option></select>
  <div role="checkbox" id="checkbox"><span id="inside-checkbox">x</span></div>
  <div role="switch" id="switch"></div>
  <div data-no-row-click><span id="inside-marked">x</span></div>
</div>`;

describe("rowActivates", () => {
  const stage = (): HTMLElement => {
    document.body.innerHTML = `${ROW}<div id="portal"><button id="outside">x</button></div>`;
    return document.getElementById("row")!;
  };
  test.each<[what: string, target: string, expected: boolean]>([
    ["a plain cell", "plain", true],
    ["the row itself", "row", true],
    ["a link", "link", false],
    ["a button", "button", false],
    ["an svg inside a button", "path", false],
    ["a select", "select", false],
    ["a checkbox and what is in it", "inside-checkbox", false],
    ["a switch", "switch", false],
    ["a child of data-no-row-click", "inside-marked", false],
    ["an event that came from a portal (outside the row)", "outside", false],
  ])("%s", (_what, id, expected) => {
    const row = stage();
    expect(rowActivates({ target: document.getElementById(id), currentTarget: row })).toBe(expected);
  });

  test("a selected text is not a click", () => {
    const row = stage();
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("plain")!);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(rowActivates({ target: document.getElementById("plain"), currentTarget: row })).toBe(false);
    selection.removeAllRanges();
    expect(rowActivates({ target: document.getElementById("plain"), currentTarget: row })).toBe(true);
  });
});

describe("TableRow and CollectionCard with onActivate", () => {
  const inner = (
    <>
      <span>plain</span>
      <a href="#x">link</a>
      <button type="button">button</button>
    </>
  );
  const cases: readonly [name: string, draw: (onActivate: () => void) => React.ReactNode][] = [
    ["TableRow", (onActivate) => <Table><TableBody><TableRow onActivate={onActivate}><TableCell>{inner}</TableCell></TableRow></TableBody></Table>],
    ["CollectionCard", (onActivate) => <ul><CollectionCard onActivate={onActivate}>{inner}</CollectionCard></ul>],
  ];
  test.each(cases)("%s: a click on a cell activates, on a link or a button does not", (_name, draw) => {
    const onActivate = mock(() => undefined);
    const view = render(draw(onActivate));
    fireEvent.click(view.getByText("link"));
    fireEvent.click(view.getByText("button"));
    expect(onActivate).not.toHaveBeenCalled();
    fireEvent.click(view.getByText("plain"));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  test.each(cases)("%s: is no tab stop and has no role", (_name, draw) => {
    const view = render(draw(() => undefined));
    const holder = view.getByText("plain").closest("[data-activatable]")!;
    expect(holder.hasAttribute("tabindex")).toBe(false);
    expect(holder.hasAttribute("role")).toBe(false);
    expect(holder.className).toContain("cursor-pointer");
  });

  test("without onActivate a row is as it was", () => {
    const view = render(<Table><TableBody><TableRow><TableCell>plain</TableCell></TableRow></TableBody></Table>);
    const row = view.getByText("plain").closest("tr")!;
    expect(row.hasAttribute("data-activatable")).toBe(false);
    expect(row.className).not.toContain("cursor-pointer");
  });
});
