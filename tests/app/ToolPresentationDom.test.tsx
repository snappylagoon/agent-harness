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

test("long shell output is in the page in full: it is clamped by the layout, not cut in the data", () => {
  const tool = presentationTool({ output: `[exit 3 in 0.1 s]\n${Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n")}` });
  const view = render(<ToolTrace tool={tool} />);
  fireEvent.click(view.getByRole("button"));
  expect(view.getByText(/line 19/)).toBeDefined();
  expect(view.queryByRole("button", { name: /more lines/ })).toBeNull();
});

test("shell summary preserves literal dollar substitutions in a command", () => {
  const view = render(<ToolTrace tool={presentationTool({ input: { command: "echo $& $$ $'" } })} />);
  expect(view.getByRole("button").textContent).toBe("Failed $ echo $& $$ $' (exit 3)");
});

test.each<[string, Partial<import("@agent-harness/app/feed/Reducer").ToolView>, string]>([
  ["shell", { output: "[exit 0 in 0.1 s]\nok" }, "shell"],
  ["file read", { name: "file_read", input: {}, output: "x" }, "read"],
  ["file write", { name: "file_write", input: {}, output: "x" }, "edit"],
  ["grep", { name: "grep", input: {}, output: "x" }, "search"],
  ["http get", { name: "http_get", input: {}, output: "x" }, "web"],
  ["agent message", { name: "agent_message", input: {}, output: "x" }, "agent"],
  ["question", { name: "ask_user_question", input: {}, output: "x" }, "ask"],
  ["issue", { name: "issue_create", input: {}, output: "x" }, "todo"],
  ["unknown tool", { name: "lookup", input: {}, output: "x" }, "other"],
  ["failed tool", { name: "file_read", input: {}, output: "x", status: "failed" as const }, "alert"],
  ["cancelled shell call", { output: "[aborted after 0.1 s: the turn was cancelled and the command killed]" }, "warning"],
])("a %s row draws the %s icon", (_label, over, kind) => {
  const view = render(<ToolTrace tool={presentationTool(over)} />);
  const icon = view.container.querySelector('[data-slot="trace-line"] [data-tool-icon]');
  expect(icon?.getAttribute("data-tool-icon")).toBe(kind);
  expect(icon?.querySelector("svg")).not.toBeNull();
});

test("a cancelled row is a warning line, not an error line", () => {
  const view = render(<ToolTrace tool={presentationTool({ output: "[aborted after 0.1 s: the turn was cancelled and the command killed]" })} />);
  expect(view.container.querySelector('[data-slot="trace-line"]')?.getAttribute("data-status")).toBe("warning");
});

test.each([
  ["agent_message", "agent"],
  ["agent_session", "agent"],
  ["agent_ask_parent", "agent"],
])("agent tool %s places its chevron immediately after the label", (name, iconKind) => {
  const view = render(<ToolTrace tool={presentationTool({ name, input: {}, output: "x" })} />);
  const trigger = view.container.querySelector('[data-slot="trace-collapsible-trigger"]')!;
  const line = trigger.querySelector('[data-slot="trace-line"]')!;
  const titleIndex = [...line.children].findIndex((child) => child.getAttribute("data-slot") === "trace-title");
  const chevron = line.children[titleIndex + 1]!;
  expect(titleIndex).toBeGreaterThanOrEqual(0);
  expect(chevron.getAttribute("data-slot")).toBe("trace-icon");
  expect(chevron.querySelector("svg")).not.toBeNull();
  expect(trigger.lastElementChild).toBe(line);
  expect(trigger.className).toContain("w-fit");
  expect(line.querySelector(`[data-tool-icon="${iconKind}"]`)).not.toBeNull();
});

test("regular tool rows keep the end-of-row chevron", () => {
  const view = render(<ToolTrace tool={presentationTool({ name: "file_read", input: {}, output: "x" })} />);
  const trigger = view.container.querySelector('[data-slot="trace-collapsible-trigger"]')!;
  const line = trigger.querySelector('[data-slot="trace-line"]')!;
  const chevron = trigger.lastElementChild!;
  expect(trigger.className).not.toContain("w-fit");
  expect(chevron.getAttribute("data-slot")).toBe("trace-icon");
  expect(chevron.querySelector("svg")).not.toBeNull();
  expect(line.querySelector('[data-slot="trace-icon"]')?.getAttribute("data-tool-icon")).toBe("read");
});

test.each([
  ["running", "Running file_read"],
  ["pending", "Queued file_read"],
] as const)("a starting tool row (%s) shows the requested input in place of the tool name", (status, words) => {
  const view = render(<ToolTrace tool={presentationTool({ name: "file_read", input: { path: "src/app.ts" }, output: null, status })} />);
  const trigger = view.container.querySelector('[data-slot="trace-collapsible-trigger"]')!;
  const line = trigger.querySelector('[data-slot="trace-line"]')!;
  expect(line.querySelector('[data-slot="trace-title"]')!.textContent).toBe("src/app.ts");
  // the words that say what is happening stay the line's title and accessible name; the tool's icon names the tool
  expect(line.getAttribute("title")).toBe(words);
  expect(trigger.getAttribute("aria-label")).toBe(words);
  // a call waiting for a person's yes says so in its label
  expect(line.textContent).not.toContain("Waiting for approval");
  expect(line.querySelector('[data-tool-icon="read"]')).not.toBeNull();
});

test("a finished tool row keeps the tool name, not the input, even when it asked for one", () => {
  const view = render(<ToolTrace tool={presentationTool({ name: "file_read", input: { path: "src/app.ts" }, output: "x", status: "succeeded" })} />);
  expect(view.container.querySelector('[data-slot="trace-title"]')!.textContent).toBe("Ran file_read");
});
