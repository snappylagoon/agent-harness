import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, releaseDom } from "./Dom";
import { ToolTrace } from "@agent-harness/app/features/chat/TurnMessages";
import { presentationTool } from "./ToolPresentationFixtures";

releaseDom();
afterEach(cleanup);

test.each([
  ["shell exit", {}],
  ["generic failure", { name: "lookup", status: "failed" as const }],
  ["generic error result", { name: "lookup", isError: true }],
])("%s has a danger summary and initially closed output", (_name, over) => {
  const view = render(<ToolTrace tool={presentationTool(over)} />);
  expect(view.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  expect(view.container.querySelector('[data-slot="trace-line"]')?.getAttribute("data-status")).toBe("error");
  fireEvent.click(view.getByRole("button"));
  expect(view.getByRole("button").getAttribute("aria-expanded")).toBe("true");
  expect(view.container.querySelector('[data-slot="code-block"][data-variant="destructive"]')).not.toBeNull();
  expect(view.getByText(/Failed/)).toBeDefined();
  expect(view.getByText("failed output", { exact: false })).toBeDefined();
});

test("a streaming failure stays closed until the person opens it", () => {
  const tool = presentationTool();
  const view = render(<ToolTrace tool={{ ...tool, status: "running", output: null }} />);
  expect(view.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  view.rerender(<ToolTrace tool={tool} />);
  expect(view.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(view.getByRole("button"));
  view.rerender(<ToolTrace tool={{ ...tool, output: `${tool.output}\nmore` }} />);
  expect(view.getByRole("button").getAttribute("aria-expanded")).toBe("true");
});

test.each([[1, "true"], [2, "false"]] as const)("an explicit disclosure choice (%i toggles) made during execution survives completion", (toggles, expanded) => {
  const tool = presentationTool();
  const view = render(<ToolTrace tool={{ ...tool, status: "running", output: null }} />);
  for (let i = 0; i < toggles; i++) fireEvent.click(view.getByRole("button"));
  view.rerender(<ToolTrace tool={tool} />);
  expect(view.getByRole("button").getAttribute("aria-expanded")).toBe(expanded);
});

test("long shell output retains its independent expansion control", () => {
  const tool = presentationTool({ output: `[exit 3 in 0.1 s]\n${Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n")}` });
  const view = render(<ToolTrace tool={tool} />);
  fireEvent.click(view.getByRole("button"));
  fireEvent.click(view.getByRole("button", { name: "Show 8 more lines" }));
  expect(view.getByText(/line 19/)).toBeDefined();
  expect(view.getByRole("button", { name: "Show less" })).toBeDefined();
});

test("shell summary preserves literal dollar substitutions in a command", () => {
  const view = render(<ToolTrace tool={presentationTool({ input: { command: "echo $& $$ $'" } })} />);
  expect(view.getByRole("button").textContent).toBe("Failed $ echo $& $$ $' (exit 3)");
});
