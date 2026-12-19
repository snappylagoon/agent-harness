import "./DomRegister";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { splitBlocks } from "@agent-harness/app/features/markdown/Blocks";
import { Markdown, MarkdownBlock } from "@agent-harness/app/features/markdown/Markdown";
import { renderProbe } from "@agent-harness/app/lib/RenderProbe";
import { native } from "@agent-harness/app/native/Native";
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

// A streamed answer: its finished blocks are parsed once, the output is the one of the whole text, and a cut is made only where it cannot change the parse.

releaseDom();
afterEach(() => { cleanup(); renderProbe.on = null; });

const SAMPLES: Record<string, string> = {
  paragraphs: "First paragraph with **bold**.\n\nSecond paragraph with `code`.\n\nThird.",
  headings: "# Title\n\nText under it.\n\n## Part\n\nMore text.\n\nEnd.",
  fenced: "Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter the code.",
  loose_list: "Items:\n\n- one\n\n- two\n\n- three\n\nAfter the list.",
  numbered: "Steps\n\n1. first\n\n2. second\n\nDone.",
  quote: "> quoted\n\n> still quoted\n\nPlain.",
  table: "Before.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter.",
  reference: "See [the doc][1].\n\nMore text.\n\n[1]: https://example.com",
  indented: "Para.\n\n    indented code\n\nPara two.",
  html: "Text.\n\n<b>raw html</b>\n\nText two.",
};

const flat = (html: string): string => html.replaceAll("\n", "").replace(/ id="base-ui-[^"]*"/g, "");

describe("splitBlocks", () => {
  test.each(Object.entries(SAMPLES))("%s: the blocks join to the text and render as the whole text does", (_name, text) => {
    const blocks = splitBlocks(text);
    expect(blocks.join("")).toBe(text);
    expect(flat(renderToStaticMarkup(<Markdown>{text}</Markdown>))).toBe(flat(renderToStaticMarkup(<MarkdownBlock text={text} />)));
  });

  test.each([
    { name: "paragraphs", cut: true }, { name: "headings", cut: true }, { name: "fenced", cut: true },
    { name: "loose_list", cut: true }, { name: "numbered", cut: true }, { name: "quote", cut: true },
    { name: "table", cut: true }, { name: "reference", cut: false }, { name: "indented", cut: true }, { name: "html", cut: false },
  ])("$name is cut: $cut", ({ name, cut }) => {
    expect(splitBlocks(SAMPLES[name]!).length > 1).toBe(cut);
  });

  test("a blank line inside a code fence is never a cut", () => {
    expect(splitBlocks("```\na\n\nb\n```")).toEqual(["```\na\n\nb\n```"]);
  });
});

test("streaming reuses finished blocks and settles each block at most once", () => {
  const paragraph = (index: number): string => `Paragraph number ${index} with **some** words in it.`;
  const full = Array.from({ length: 40 }, (_, index) => paragraph(index)).join("\n\n");
  const renders: string[] = [];
  renderProbe.on = (name) => { if (name === "markdown-block") renders.push(name); };
  const view = render(<Markdown streaming>{""}</Markdown>);
  let deltas = 0;
  for (let end = 4; end <= full.length; end += 4) { view.rerender(<Markdown streaming>{full.slice(0, end)}</Markdown>); deltas += 1; }
  // One render for the open block of each delta, plus one per block that settled; never one per block per delta.
  expect(renders.length).toBeLessThanOrEqual(deltas + 40 + 2);
  const beforeSettling = renders.length;
  view.rerender(<Markdown>{full}</Markdown>);
  // Completion switches incomplete-syntax repair off; one final pass per block preserves literal unfinished syntax.
  expect(renders.length - beforeSettling).toBeLessThanOrEqual(40);
  expect(renders.length).toBeLessThan((deltas * 40) / 4);
});

test.each([false, true])("external links require native confirmation: accepted=%s", (accepted) => {
  const confirm = spyOn(window, "confirm").mockReturnValue(accepted);
  const open = spyOn(native, "openExternal").mockResolvedValue(undefined);
  try {
    const view = render(<Markdown>{"[Read documentation](https://example.com/docs)"}</Markdown>);
    fireEvent.click(view.getByRole("link", { name: "Read documentation" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(open.mock.calls).toEqual(accepted ? [["https://example.com/docs"]] : []);
  } finally { confirm.mockRestore(); open.mockRestore(); }
});

const DISPLAY_TABLE = "| Display | Resolution | Role |\n|---|---:|:---:|\n| DISPLAY1 | 2048×1152 | Primary |\n| DISPLAY5 | 2560×1440 | Secondary |\n| DISPLAY2 | 2560×1440 | Secondary |";
test.each([false, true])("message tables render as cells while streaming=%s", (streaming) => {
  const view = render(<Markdown streaming={streaming}>{DISPLAY_TABLE}</Markdown>);
  const table = within(view.getByRole("table"));
  expect(table.getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Display", "Resolution", "Role"]);
  expect(table.getAllByRole("row").slice(1).map(row => within(row).getAllByRole("cell").map(cell => cell.textContent))).toEqual([
    ["DISPLAY1", "2048×1152", "Primary"], ["DISPLAY5", "2560×1440", "Secondary"], ["DISPLAY2", "2560×1440", "Secondary"],
  ]);
  expect(table.getAllByRole("columnheader")[1]?.style.textAlign).toBe("right");
});

const codeText = (root: HTMLElement): string => [...root.querySelectorAll(".cm-content .cm-line")].map(line => line.textContent ?? "").join("\n");
test.each([
  ["ts", 'const message = "hello";\n'],
  ["py", 'message = "hello"\nprint(message)\n'],
  ["pwsh", '$message = "hello"\nWrite-Output $message\n'],
  ["csharp", 'using System;\npublic class Example { public string Name = "Hello"; }\n'],
  ["C#", 'class Example { int Value = 42; }\n'],
  ["cs", 'class Example { int Value = 42; }\n'],
  ["go", 'package main\nfunc main() { println("hello") }\n'],
  ["rs", 'fn main() { println!("hello"); }\n'],
])("fenced %s code uses a read-only highlighted CodeMirror document", async (language, text) => {
  const view = render(<Markdown>{`\`\`\`${language}\n${text}\`\`\``}</Markdown>);
  await waitFor(() => expect(view.container.querySelector(".cm-line span")).not.toBeNull());
  expect(codeText(view.container)).toBe(text);
  expect(view.container.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
});
test.each(["", "unknown-language"])("code with language %s stays readable as plain text", async (language) => {
  const text = "literal <tag> text\n";
  const view = render(<Markdown>{`\`\`\`${language}\n${text}\`\`\``}</Markdown>);
  await waitFor(() => expect(view.container.querySelector(".cm-content")).not.toBeNull());
  expect(codeText(view.container)).toBe(text);
});
test("switching a code block's language updates its document", async () => {
  const view = render(<Markdown>{"```ts\nconst before = 1;\n```"}</Markdown>);
  await waitFor(() => expect(view.container.querySelector(".cm-content")).not.toBeNull());
  view.rerender(<Markdown>{'```py\nmessage = "after"\n```'}</Markdown>);
  await waitFor(() => expect(codeText(view.container)).toBe('message = "after"\n'));
  expect(view.container.querySelector("[data-slot=markdown-code-editor]")?.getAttribute("data-language")).toBe("py");
});
test("streamed code retains all lines as new syntax arrives", async () => {
  const view = render(<Markdown streaming>{"```ts\nconst first = 1;\n"}</Markdown>);
  await waitFor(() => expect(view.container.querySelector(".cm-content")).not.toBeNull());
  const editor = view.container.querySelector(".cm-editor");
  view.rerender(<Markdown streaming>{"```ts\nconst first = 1;\nconst second = 2;"}</Markdown>);
  expect(codeText(view.container)).toBe("const first = 1;\nconst second = 2;\n");
  expect(view.container.querySelector(".cm-editor")).toBe(editor);
});
test("code can fold and expand without changing copied source", async () => {
  const text = "function example() {\n  return 42;\n}\n";
  const view = render(<Markdown>{"```ts\n" + text + "```"}</Markdown>);
  await waitFor(() => expect(view.container.querySelector(".cm-foldGutter [title]")).not.toBeNull());
  expect(view.container.querySelector('[data-slot=markdown-block-actions]')?.querySelectorAll('button')).toHaveLength(2);
  fireEvent.click(within(view.container).getByRole("button", { name: "ts options" }));
  fireEvent.click(await within(document.body).findByRole("menuitem", { name: "Collapse all" }));
  await waitFor(() => expect(view.container.querySelector(".cm-foldPlaceholder")).not.toBeNull());
  const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try { fireEvent.click(within(view.container).getByRole("button", { name: "Copy ts" })); await waitFor(() => expect(copy).toHaveBeenCalledWith(text)); } finally { copy.mockRestore(); }
  fireEvent.click(within(view.container).getByRole("button", { name: "ts options" }));
  fireEvent.click(await within(document.body).findByRole("menuitem", { name: "Expand all" }));
  expect(view.container.querySelector(".cm-foldPlaceholder")).toBeNull();
  expect(codeText(view.container)).toBe(text);
});

test("streamed C# gains line folds when closing braces arrive and preserves them on append", async () => {
  const start = 'class Example\n{\n  string text = "}";\n  // }\n  void Main()\n  {\n    Run();\n';
  const ui = render(<Markdown streaming>{'```csharp\n' + start}</Markdown>);
  await waitFor(() => expect(ui.container.querySelector('.cm-line span')).not.toBeNull());
  expect(ui.container.querySelector('.cm-foldGutter [title="Fold line"]')).toBeNull();
  ui.rerender(<Markdown streaming>{'```csharp\n' + start + '  }\n}\n'}</Markdown>);
  await waitFor(() => expect(ui.container.querySelector('.cm-foldGutter [title="Fold line"]')).not.toBeNull());
  fireEvent.click(within(ui.container).getByRole('button', { name: 'csharp options' }));
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'Collapse all' }));
  await waitFor(() => expect(ui.container.querySelector('.cm-foldPlaceholder')).not.toBeNull());
  ui.rerender(<Markdown>{'```csharp\n' + start + '  }\n}\n// end\n```'}</Markdown>);
  expect(ui.container.querySelector('.cm-foldPlaceholder')).not.toBeNull();
  fireEvent.click(within(ui.container).getByRole('button', { name: 'csharp options' }));
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'Expand all' }));
  expect(ui.container.querySelector('.cm-foldPlaceholder')).toBeNull();
});

describe("rich block headers", () => {
  test("headers apply only to code, tables, display math and diagrams", () => {
    const text = "# Heading\n\nProse with `inline`.\n\n- item\n\n> quote\n\n```ts\nconst answer = 42;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n$$\nx^2\n$$\n\n```mermaid\ngraph TD\nA --> B\n```";
    const ui = render(<Markdown>{text}</Markdown>);
    expect([...ui.container.querySelectorAll('[data-slot=markdown-rich-block]')].map((block) => block.getAttribute('data-type'))).toEqual(['ts', 'Table', 'KaTeX', 'Mermaid']);
    expect(ui.container.querySelector('table')).not.toBeNull();
    expect(ui.container.querySelector('.katex')).not.toBeNull();
  });
  test.each([
    ['ts', '```ts\nconst answer = 42;\n```', 'const answer = 42;\n'],
    ['Table', '| a | b |\n|---|---|\n| 1 | 2 |', '| a | b |\n| --- | --- |\n| 1 | 2 |'],
    ['KaTeX', '$$\nx^2\n$$', 'x^2'],
    ['Mermaid', '```mermaid\ngraph TD\nA --> B\n```', 'graph TD\nA --> B\n'],
  ])('copies %s source with confirmation feedback', async (type, text, expected) => {
    const copy = spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    try {
      const ui = render(<Markdown>{text}</Markdown>);
      if (type === "ts") await waitFor(() => expect(ui.container.querySelector(".cm-content")).not.toBeNull());
      const visual = type !== 'ts' && type !== 'Table';
      if (visual) {
        fireEvent.click(within(ui.container).getByRole('button', { name: `${type} options` }));
        fireEvent.click(await within(document.body).findByRole('menuitem', { name: 'Copy as code' }));
      } else fireEvent.click(within(ui.container).getByRole('button', { name: `Copy ${type}` }));
      await waitFor(() => expect(copy).toHaveBeenCalledWith(expected));
      if (!visual) await waitFor(() => expect(within(ui.container).getByRole('button', { name: `Copied ${type}` })).toBeDefined());
    } finally { copy.mockRestore(); }
  });
});
