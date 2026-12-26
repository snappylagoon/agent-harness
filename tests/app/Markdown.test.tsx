import "./DomRegister";
import { beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { forgetCodeEditor } from "@agent-harness/app/features/markdown/CodeFence";
import { Markdown } from "@agent-harness/app/features/markdown/Markdown";
import { parseFileLink } from "@agent-harness/app/features/markdown/FileLink";
import { safeLinkUrl } from "@agent-harness/app/features/markdown/Sanitize";

// Another test file may have loaded the code editor already; a static render must start as the first block of a fresh app does.
beforeEach(forgetCodeEditor);

const MALICIOUS = [
  "<script>alert('xss')</script>",
  '<img src=x onerror="alert(1)">',
  '<a href="https://ok.example" onclick="steal()">raw anchor</a>',
  '<iframe src="https://evil.example"></iframe>',
  "[js](javascript:alert(1))",
  "[tabbed](java\tscript:alert(1))",
  "[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
  "![beacon](https://evil.example/track.png)",
  "[fine](https://example.com/page)",
].join("\n\n");

describe.each([false, true])("Markdown streaming=%s", (streaming) => {
  const html = renderToStaticMarkup(<Markdown streaming={streaming}>{MALICIOUS}</Markdown>);

  test.each([
    ["an active element", /<(script|iframe|img|object|embed|style|link|form)\b/i],
    ["an event handler attribute", /<[^>]*\son\w+\s*=/i],
    ["a src attribute (nothing is fetched)", /<[^>]*\ssrc\s*=/i],
    ["a link that is not http, https, mailto or an anchor", /<a\b[^>]*\shref="(?!https?:|mailto:|#)/i],
  ])("the output holds no %s", (_name, pattern) => {
    expect(pattern.test(html)).toBe(false);
  });

  test("the patterns do catch what they look for (a control)", () => {
    const hostile = '<img src="x" onerror="y"><a href="javascript:z">a</a><script>w</script>';
    for (const pattern of [/<(script|iframe|img)\b/i, /<[^>]*\son\w+\s*=/i, /<[^>]*\ssrc\s*=/i, /<a\b[^>]*\shref="(?!https?:|mailto:|#)/i]) {
      expect(pattern.test(hostile)).toBe(true);
    }
  });

  test("raw HTML is shown as text, an ordinary link survives, an image shows its alt text", () => {
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('href="https://example.com/page"');
    expect(html).toContain("[image: beacon]");
  });

  test("formatting still works", () => {
    expect(renderToStaticMarkup(<Markdown>{"**bold** and `code`\n\n- one\n- two"}</Markdown>)).toContain("<strong>bold</strong>");
  });
});

test.each([
  ["**streaming", "**streaming**", "<strong>streaming</strong>"],
  ["*streaming", "*streaming*", "<em>streaming</em>"],
  ["```ts\nconst answer = 42;", "```ts\nconst answer = 42;\n```", "const answer = 42;"],
])("incomplete Markdown %s settles without losing its content", (partial, completed, content) => {
  const live = renderToStaticMarkup(<Markdown streaming>{partial}</Markdown>);
  const settled = renderToStaticMarkup(<Markdown>{completed}</Markdown>);
  expect(live).toContain(content);
  expect(settled).toContain(content);
});

test("completed text keeps literal unfinished Markdown", () => {
  const html = renderToStaticMarkup(<Markdown>{"**literal"}</Markdown>);
  expect(html).toContain("**literal");
  expect(html).not.toContain("<strong>");
});

test.each([
  ["C:\\repo\\a.ts:12:3", "C:/repo/a.ts", 12, 3],
  ["/C:/Repo%20Name/a.ts#L7-L9", "C:/Repo Name/a.ts", 7, undefined],
  ["file:///C:/Repo%20Name/a.ts#L4C2", "C:/Repo Name/a.ts", 4, 2],
  ["file://localhost/tmp/a.ts:3", "/tmp/a.ts", 3, undefined],
  ["../my%20folder/a.ts:5", "../my folder/a.ts", 5, undefined],
])("parses a transcript file destination %s", (href, path, line, column) => {
  expect(parseFileLink(href)).toEqual({ path, position: { line, ...(column === undefined ? {} : { column }) } });
});

test.each([
  "//example.test/a.ts", "file://example.test/a.ts", "file:relative.txt", "javascript:alert(1)",
  "src/a.ts:0", "src/%broken.ts", "src/a.ts#section", String.raw`\\?\C:\a.ts`,
])("does not recognize %s as a file destination", (href) => {
  expect(parseFileLink(href)).toBeNull();
});

test.each([false, true])("file destinations stay inside assistant Markdown (streaming=%s)", (streaming) => {
  const text = "[source](</C:/Repo Name/a.ts:12:3>) [web](https://example.test) ![local image](file:///tmp/a.png)";
  const ordinary = renderToStaticMarkup(<Markdown streaming={streaming}>{text}</Markdown>);
  const assistant = renderToStaticMarkup(<Markdown streaming={streaming} openFile={() => {}}>{text}</Markdown>);
  expect(ordinary).not.toContain(">source</button>");
  expect(assistant).toContain(">source</button>");
  expect(assistant).toContain('href="https://example.test"');
  expect(assistant).not.toMatch(/(?:href|src)="(?:file:|\/C:)/);
});

describe("safeLinkUrl", () => {
  test.each([
    ["https://example.com/a?b=1", "https://example.com/a?b=1"],
    ["http://example.com", "http://example.com"],
    ["mailto:me@example.com", "mailto:me@example.com"],
    ["#section", "#section"],
    ["javascript:alert(1)", null],
    ["JaVaScRiPt:alert(1)", null],
    ["  javascript:alert(1)", null],
    ["java\tscript:alert(1)", null],
    ["data:text/html,hi", null],
    ["file:///etc/passwd", null],
    ["vbscript:x", null],
    ["blob:https://x/y", null],
    ["/relative/path", null],
    ["", null],
  ])("%j", (url, expected) => {
    expect(safeLinkUrl(url)).toBe(expected);
  });
});
