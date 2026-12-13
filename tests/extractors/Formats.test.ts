import { describe, expect, test } from "bun:test";

import { defaultExtractors } from "@agent-harness/plugin-extractors";
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction } from "@agent-harness/sessions/files/Extractor";

import { bytesOf, docx, DOCX, para, pdf, pdfText, pptx, PPTX, table, xlsx, XLSX, zip } from "./Fixtures";

// Every extraction goes through the registry, so the worker path is the one under test.
const registry = defaultExtractors().reduce((all, one) => all.register(one), new FileExtractors());
const run = (bytes: Uint8Array, mediaType: string, limits = {}): Promise<IExtraction> => registry.extract({ bytes, mediaType }, limits);
const shape = (result: IExtraction): [string, string][] => result.units.map((unit) => [unit.label, unit.text]);

describe("text-like", () => {
  const cases: readonly (readonly [label: string, type: string, text: string, units: [string, string][]])[] = [
    ["plain text is one text unit", "text/plain", "one\ntwo", [["text 1", "one\ntwo"]]],
    ["csv stays as text", "text/csv", "a,b\n1,2", [["text 1", "a,b\n1,2"]]],
    ["json stays as text", "application/json", '{"a":1}', [["text 1", '{"a":1}']]],
    ["markdown splits at headings", "text/markdown", "intro\n# One\nbody 1\n## Two\nbody 2", [["section 1", "intro"], ["section One", "# One\nbody 1"], ["section Two", "## Two\nbody 2"]]],
    ["a heading inside a code fence is not one", "text/markdown", "# A\n```\n# not\n```", [["section A", "# A\n```\n# not\n```"]]],
    [
      "html drops script and style and keeps headings and paragraphs",
      "text/html",
      "<html><head><title>t</title><style>p{}</style></head><body><script>x()</script><h1>Title</h1><p>Hello &amp; bye</p><h2>Next</h2><p>More</p></body></html>",
      [["section Title", "# Title\nHello & bye"], ["section Next", "## Next\nMore"]],
    ],
  ];
  test.each(cases)("%s", async (_label, type, text, units) => {
    expect(shape(await run(bytesOf(text), type))).toEqual(units);
  });

  const encodings: readonly (readonly [label: string, bytes: number[], text: string, warning: string])[] = [
    ["a UTF-8 BOM is dropped", [0xef, 0xbb, 0xbf, 0x68, 0x69], "hi", ""],
    ["UTF-16 little endian with a BOM", [0xff, 0xfe, 0x68, 0x00, 0x69, 0x00], "hi", ""],
    ["UTF-16 big endian with a BOM", [0xfe, 0xff, 0x00, 0x68, 0x00, 0x69], "hi", ""],
    ["invalid UTF-8 falls back to windows-1252 with a warning", [0x63, 0x61, 0x66, 0xe9], "café", "not valid UTF-8"],
  ];
  test.each(encodings)("%s", async (_label, bytes, text, warning) => {
    const result = await run(Uint8Array.from(bytes), "text/plain");
    expect(result.units[0]?.text).toBe(text);
    expect(result.warnings.join()).toContain(warning);
  });
});

describe("docx", () => {
  test("a section per heading, tables as tab-separated rows, images counted", async () => {
    const body = [
      para("Preface"),
      para("Introduction", "Heading1"),
      para("First paragraph."),
      table([["a", "b"], ["c", "d"]]),
      "<w:p><w:r><w:drawing/></w:r></w:p>",
      para("Methods", "Heading2"),
      para("Second."),
    ].join("");
    const result = await run(docx(body), DOCX);
    expect(shape(result)).toEqual([
      ["section 1", "Preface"],
      ["section Introduction", "Introduction\nFirst paragraph.\na\tb\nc\td"],
      ["section Methods", "Methods\nSecond."],
    ]);
    expect(result.warnings).toEqual(["1 image(s) ignored"]);
  });

  test("without headings the paragraphs are chunked up to the unit cap", async () => {
    const result = await run(docx(Array.from({ length: 6 }, (_, i) => para(`paragraph ${i} `.repeat(3))).join("")), DOCX, { maxUnitChars: 80 });
    expect(result.units.length).toBeGreaterThan(1);
    expect(result.units.every((unit) => unit.text.length <= 80)).toBe(true);
    expect(result.units.map((unit) => unit.label)).toEqual(["section 1", ...result.units.slice(1).map((_, i) => `section 1 (${i + 2})`)]);
  });

  test("footnotes come last", async () => {
    const notes = '<w:footnotes xmlns:w="x"><w:footnote w:type="separator"><w:p><w:r><w:t>---</w:t></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>A note</w:t></w:r></w:p></w:footnote></w:footnotes>';
    const result = await run(docx(para("Body"), { "word/footnotes.xml": notes }), DOCX);
    expect(shape(result)).toEqual([["section 1", "Body"], ["section footnotes", "A note"]]);
  });
});

describe("pptx", () => {
  test("a unit per slide in presentation order with title, body and notes", async () => {
    const result = await run(
      pptx([
        { title: "Intro", body: ["Welcome", "Agenda"], notes: ["Say hello"] },
        { body: ["Only a body"] },
      ]),
      PPTX,
    );
    expect(shape(result)).toEqual([
      ["slide 1: Intro", "Intro\nWelcome\nAgenda\nNotes:\nSay hello"],
      ["slide 2", "Only a body"],
    ]);
    expect(result.units.map((unit) => unit.kind)).toEqual(["slide", "slide"]);
  });
});

describe("xlsx", () => {
  test("a unit per sheet: shared strings, cached formula values, booleans, gaps, hidden sheets noted", async () => {
    const result = await run(
      xlsx(
        [
          { name: "Budget", rows: ['<c r="A1" t="s"><v>0</v></c><c r="C1"><v>3</v></c>', '<c r="A2" t="b"><v>1</v></c><c r="B2"><f>1+2</f><v>3</v></c>', '<c r="A3" t="inlineStr"><is><t>inline</t></is></c>'] },
          { name: "Old", hidden: true, rows: ['<c r="A1" t="str"><v>x</v></c>'] },
        ],
        ["Item"],
      ),
      XLSX,
    );
    expect(shape(result)).toEqual([["sheet Budget", "Item\t\t3\nTRUE\t3\ninline"], ["sheet Old", "x"]]);
    expect(result.warnings).toEqual(["sheet Old is hidden"]);
  });

  test("rows past the bound are cut with a warning", async () => {
    const rows = Array.from({ length: 5100 }, (_, i) => `<c r="A${i + 1}"><v>${i}</v></c>`);
    const result = await run(xlsx([{ name: "Big", rows }]), XLSX, { maxChars: 10_000_000, maxUnits: 100_000 });
    expect(result.warnings).toEqual(["sheet Big cut at 5000 rows"]);
  });
});

describe("pdf", () => {
  const fixtures: readonly (readonly [label: string, bytes: Uint8Array, units: [string, string][], warning: string])[] = [
    ["a page of text", pdf([[pdfText(72, 700, "Hello PDF world"), pdfText(72, 680, "Second line")]]), [["page 1", "Hello PDF world\nSecond line"]], ""],
    ["pages in order", pdf([[pdfText(72, 700, "One")], [pdfText(72, 700, "Two")]]), [["page 1", "One"], ["page 2", "Two"]], ""],
    ["a scanned page has no units and a warning", pdf([[pdfText(72, 700, "Text")], "image"]), [["page 1", "Text"]], "page(s) 2"],
  ];
  test.each(fixtures)("%s", async (_label, bytes, units, warning) => {
    const result = await run(bytes, "application/pdf");
    expect(shape(result)).toEqual(units);
    expect(result.warnings.join()).toContain(warning);
  });

  test("two columns are read, left then right (reading order is the library's)", async () => {
    const result = await run(pdf([[pdfText(72, 700, "Left one"), pdfText(72, 680, "Left two"), pdfText(320, 700, "Right one")]]), "application/pdf");
    expect(result.units[0]?.text).toContain("Left one");
    expect(result.units[0]?.text).toContain("Right one");
  });

  test("bytes that are not a PDF are corrupt", async () => {
    await expect(run(bytesOf("not a pdf"), "application/pdf")).rejects.toMatchObject({ code: "corrupt" });
  });
});

describe("refusals", () => {
  const cases: readonly (readonly [label: string, bytes: Uint8Array, type: string, code: string])[] = [
    ["a legacy doc", bytesOf("x"), "application/msword", "unsupported"],
    ["a legacy ppt", bytesOf("x"), "application/vnd.ms-powerpoint", "unsupported"],
    ["a legacy xls", bytesOf("x"), "application/vnd.ms-excel", "unsupported"],
    ["bytes that are not a zip", bytesOf("plain"), DOCX, "corrupt"],
    ["a zip without the main part", zip({ "other.xml": "<a/>" }), XLSX, "corrupt"],
  ];
  test.each(cases)("%s", async (_label, bytes, type, code) => {
    await expect(run(bytes, type)).rejects.toMatchObject({ code });
  });
});

describe("caps on the output", () => {
  const text = Array.from({ length: 30 }, (_, i) => `line number ${i}`).join("\n");
  test("a long text is split so no unit passes maxUnitChars", async () => {
    const result = await run(bytesOf(text), "text/plain", { maxUnitChars: 100 });
    expect(result.units.length).toBeGreaterThan(3);
    expect(result.units.every((unit) => unit.text.length <= 100)).toBe(true);
    expect(result.units.map((unit) => unit.index)).toEqual(result.units.map((_, i) => i));
  });

  const caps: readonly (readonly [limit: string, limits: object, check: (result: IExtraction) => boolean])[] = [
    ["maxUnits", { maxUnitChars: 100, maxUnits: 2 }, (result) => result.units.length === 2],
    ["maxChars", { maxUnitChars: 100, maxChars: 150 }, (result) => result.units.reduce((sum, unit) => sum + unit.text.length, 0) === 150],
  ];
  test.each(caps)("%s ends the output, flags it and names the limit", async (limit, limits, check) => {
    const result = await run(bytesOf(text), "text/plain", limits);
    expect(check(result)).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.warnings.join()).toContain(limit);
  });
});
