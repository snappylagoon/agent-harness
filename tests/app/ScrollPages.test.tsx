import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { PAGE_SIZE, ScrollPages } from "@agent-harness/app/features/settings/ScrollPages";

// The first page of a collection is what is drawn before any scrolling (the next pages are added by the scroll handler, which needs a layout: see ScreensUi).

const items = Array.from({ length: PAGE_SIZE * 2 + 5 }, (_, index) => index);

describe("ScrollPages", () => {
  test("draws one page of a long list and says how many there are", () => {
    const html = renderToStaticMarkup(<ScrollPages items={items} resetKey="">{(visible) => <span>{visible.length}</span>}</ScrollPages>);
    expect(html).toContain(`<span>${PAGE_SIZE}</span>`);
    expect(html).toContain(`data-total="${items.length}"`);
  });

  test("draws a short list whole", () => {
    const html = renderToStaticMarkup(<ScrollPages items={[1, 2, 3]} resetKey="">{(visible) => <span>{visible.length}</span>}</ScrollPages>);
    expect(html).toContain("<span>3</span>");
  });
});
