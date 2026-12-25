import "./DomRegister";
import { afterEach, expect, test } from "bun:test";

import { CodeFence, preloadCodeEditor } from "@agent-harness/app/features/markdown/CodeFence";
import { setOnScreen } from "./DomRegister";
import { cleanup, render, waitFor } from "./Dom";

afterEach(() => { cleanup(); setOnScreen(() => true); });

// Heights and the unmoved view need layout: tests/e2e/ChatOpen.browser.ts.
test.each([
  { seen: false, editors: 0 },
  { seen: true, editors: 1 },
])("a code block is an editor only near what is seen (seen: $seen)", async ({ seen, editors }) => {
  setOnScreen(() => seen);
  await preloadCodeEditor();
  const view = render(<CodeFence text="const a = 1;" language="ts" />);
  await waitFor(() => expect(view.container.querySelectorAll(".cm-editor")).toHaveLength(editors));
  expect(view.container.textContent).toContain("const a = 1;");
});
