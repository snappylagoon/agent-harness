import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction, IFileExtractor, IFileInput, IFileLimits } from "@agent-harness/sessions/files/Extractor";

import { UnitBuilder } from "./Units";
import { attrOf, child, childrenOf, descendants, parseXml, tagOf, textOfNode } from "./Xml";
import type { XNode } from "./Xml";
import { SafeZip } from "./Zip";

export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const HEADING_STYLE = /^(?:heading\s*\d|title|subtitle)$/i;

/** The text of a paragraph or any run container: runs, tabs, breaks and hyperlinks; deleted text and fallbacks are left out. */
function textOf(node: XNode, counts: { images: number }): string {
  const own = textOfNode(node);
  if (own !== undefined) {
    return own;
  }
  switch (tagOf(node)) {
    case "t":
      return childrenOf(node).map((kid) => textOfNode(kid) ?? "").join("");
    case "tab":
      return "\t";
    case "br":
    case "cr":
      return "\n";
    case "drawing":
    case "pict":
      counts.images += 1;
      return "";
    case "delText":
    case "Fallback":
    case "pPr":
    case "rPr":
      return "";
    default:
      return childrenOf(node)
        .map((kid) => textOf(kid, counts))
        .join("");
  }
}

function styleOf(paragraph: XNode): string {
  const style = child(child(paragraph, "pPr") ?? {}, "pStyle");
  return style === undefined ? "" : (attrOf(style, "val") ?? "");
}

/** A table as tab-separated rows; a cell is the text of its paragraphs on one line. */
function tableText(table: XNode, counts: { images: number }): string[] {
  const rows: string[] = [];
  for (const row of descendants(childrenOf(table), "tr")) {
    const cells = childrenOf(row)
      .filter((cell) => tagOf(cell) === "tc")
      .map((cell) =>
        descendants(childrenOf(cell), "p")
          .map((paragraph) => textOf(paragraph, counts).replace(/[\t\n]+/g, " ").trim())
          .filter((text) => text !== "")
          .join(" "),
      );
    rows.push(cells.join("\t"));
  }
  return rows;
}

/** Word documents: one section unit per heading-delimited block, else per chunk of paragraphs. */
export class DocxExtractor implements IFileExtractor {
  readonly name = "docx";
  readonly version = "1";
  readonly worker = { module: import.meta.url, export: "docxExtractor" };

  handles(mediaType: string): boolean {
    return mediaType === DOCX;
  }

  async extract(input: IFileInput, limits: IFileLimits): Promise<IExtraction> {
    const zip = new SafeZip(input.bytes, limits);
    const main = zip.readText("word/document.xml");
    if (main === undefined) {
      throw new FileExtractionError(FileExtractionCode.Corrupt, "not a Word document: word/document.xml is missing");
    }
    const counts = { images: 0 };
    const builder = new UnitBuilder(limits, this);
    const body = descendants(parseXml(main, "word/document.xml"), "body")[0];
    let blocks = 0;
    builder.begin("section", "section 1");
    for (const block of body === undefined ? [] : childrenOf(body)) {
      if (builder.full) {
        break;
      }
      const tag = tagOf(block);
      if (tag === "p") {
        const text = textOf(block, counts).replace(/\n+$/, "").trim();
        if (HEADING_STYLE.test(styleOf(block)) && text !== "") {
          builder.begin("section", `section ${text}`);
          builder.line(text);
        } else if (text !== "") {
          builder.line(text);
        }
      } else if (tag === "tbl") {
        for (const row of tableText(block, counts)) {
          builder.line(row);
        }
      }
      blocks += 1;
    }
    this.footnotes(zip, builder, counts);
    if (blocks === 0) {
      builder.warn("the document body is empty");
    }
    if (counts.images > 0) {
      builder.warn(`${counts.images} image(s) ignored`);
    }
    return builder.finish();
  }

  private footnotes(zip: SafeZip, builder: UnitBuilder, counts: { images: number }): void {
    const text = zip.readText("word/footnotes.xml");
    if (text === undefined || builder.full) {
      return;
    }
    const notes = descendants(parseXml(text, "word/footnotes.xml"), "footnote").filter((note) => {
      const type = attrOf(note, "type");
      return type !== "separator" && type !== "continuationSeparator" && type !== "continuationNotice";
    });
    const lines = notes.map((note) => textOf(note, counts).trim()).filter((line) => line !== "");
    if (lines.length > 0) {
      builder.begin("section", "section footnotes");
      lines.forEach((line) => builder.line(line));
    }
  }
}

export const docxExtractor = new DocxExtractor();
