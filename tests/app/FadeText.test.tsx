import { afterEach, expect, test } from "bun:test";
import { cleanup, releaseDom, render } from "./Dom";
import { FadeText } from "@agent-harness/app/components/ui/fade-text";
import { paneExcerpt } from "@agent-harness/app/features/layout/TabPreview";

releaseDom();
afterEach(cleanup);
test.each([[120, 80, false], [120, 300, true], [0, 300, false]])("overflow with %s available and %s text pixels = %s", (width, textWidth, expected) => {
  const ui = render(<FadeText data-testid="name">Before</FadeText>);
  const label = ui.getByTestId("name");
  Object.defineProperty(label, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(label.firstElementChild, "scrollWidth", { configurable: true, value: textWidth });
  ui.rerender(<FadeText data-testid="name">Complete name stays accessible</FadeText>);
  expect(label.getAttribute("data-overflow")).toBe(String(expected));
  expect(label.textContent).toBe("Complete name stays accessible");
});
test("tab excerpts read loaded pane content without controls or composer drafts", () => {
  render(<div data-pane-id="preview-test"><header>Heading</header><p>Saved answer</p><button>Actions</button><div contentEditable suppressContentEditableWarning>Unsent draft</div><span className="sr-only">Hidden label</span><style>{"ignored styles"}</style></div>);
  expect(paneExcerpt("preview-test")).toBe("Saved answer");
  expect(paneExcerpt("missing")).toBe("");
});
