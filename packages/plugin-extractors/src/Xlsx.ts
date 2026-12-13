import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction, IFileExtractor, IFileInput, IFileLimits } from "@agent-harness/sessions/files/Extractor";

import { UnitBuilder } from "./Units";
import { allText, attrOf, child, childrenOf, descendants, parseXml, relationships, tagOf, textOfNode } from "./Xml";
import type { XNode } from "./Xml";
import { SafeZip } from "./Zip";

export const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The most rows and columns of one sheet that are read; more is cut with a warning. */
export const SHEET_MAX_ROWS = 5000;
export const SHEET_MAX_COLUMNS = 100;

/** Column letters to a zero-based index: `A` is 0, `AA` is 26. */
function columnOf(reference: string): number {
  let column = 0;
  for (const char of reference) {
    const code = char.charCodeAt(0);
    if (code < 65 || code > 90) {
      break;
    }
    column = column * 26 + (code - 64);
  }
  return column - 1;
}

/** Text of a shared string or inline string: its `t` runs, not the phonetic `rPh` runs. */
function stringText(node: XNode): string {
  const own = textOfNode(node);
  if (own !== undefined) {
    return own;
  }
  const tag = tagOf(node);
  if (tag === "rPh" || tag === "phoneticPr") {
    return "";
  }
  return childrenOf(node).map(stringText).join("");
}

function cellValue(cell: XNode, shared: readonly string[]): string {
  const type = attrOf(cell, "t") ?? "n";
  if (type === "inlineStr") {
    const inline = child(cell, "is");
    return inline === undefined ? "" : stringText(inline);
  }
  const raw = child(cell, "v");
  const value = raw === undefined ? "" : allText(raw);
  switch (type) {
    case "s":
      return shared[Number(value)] ?? "";
    case "b":
      return value === "1" ? "TRUE" : "FALSE";
    default:
      return value;
  }
}

/** Excel: one sheet unit per sheet, rows as tab-separated lines, shared strings resolved, cached formula values. */
export class XlsxExtractor implements IFileExtractor {
  readonly name = "xlsx";
  readonly version = "1";
  readonly worker = { module: import.meta.url, export: "xlsxExtractor" };

  handles(mediaType: string): boolean {
    return mediaType === XLSX;
  }

  async extract(input: IFileInput, limits: IFileLimits): Promise<IExtraction> {
    const zip = new SafeZip(input.bytes, limits);
    const workbook = zip.readText("xl/workbook.xml");
    if (workbook === undefined) {
      throw new FileExtractionError(FileExtractionCode.Corrupt, "not an Excel file: xl/workbook.xml is missing");
    }
    const rels = relationships(zip.readText("xl/_rels/workbook.xml.rels"), "xl");
    const sharedXml = zip.readText("xl/sharedStrings.xml");
    const shared = sharedXml === undefined ? [] : descendants(parseXml(sharedXml, "xl/sharedStrings.xml"), "si").map(stringText);
    const builder = new UnitBuilder(limits, this);
    for (const sheet of descendants(parseXml(workbook, "xl/workbook.xml"), "sheet")) {
      if (builder.full) {
        break;
      }
      const name = attrOf(sheet, "name") ?? "sheet";
      const path = rels.get(attrOf(sheet, "r:id") ?? "")?.target;
      const xml = path === undefined ? undefined : zip.readText(path);
      if (path === undefined || xml === undefined) {
        builder.warn(`sheet ${name} is missing from the file`);
        continue;
      }
      if (attrOf(sheet, "state") === "hidden" || attrOf(sheet, "state") === "veryHidden") {
        builder.warn(`sheet ${name} is hidden`);
      }
      builder.begin("sheet", `sheet ${name}`);
      this.rows(parseXml(xml, path), shared, builder, name);
    }
    return builder.finish();
  }

  private rows(tree: readonly XNode[], shared: readonly string[], builder: UnitBuilder, sheet: string): void {
    let rows = 0;
    for (const row of descendants(tree, "row")) {
      if (builder.full) {
        return;
      }
      if (rows >= SHEET_MAX_ROWS) {
        builder.warn(`sheet ${sheet} cut at ${SHEET_MAX_ROWS} rows`);
        return;
      }
      const cells: string[] = [];
      let at = 0;
      for (const cell of childrenOf(row).filter((kid) => tagOf(kid) === "c")) {
        const reference = attrOf(cell, "r");
        at = reference === undefined ? at : Math.max(columnOf(reference), at);
        if (at >= SHEET_MAX_COLUMNS) {
          builder.warn(`sheet ${sheet} cut at ${SHEET_MAX_COLUMNS} columns`);
          break;
        }
        cells[at] = cellValue(cell, shared).replace(/[\t\r\n]+/g, " ");
        at += 1;
      }
      const line = Array.from(cells, (value) => value ?? "").join("\t");
      if (line.replace(/\t/g, "") !== "") {
        builder.line(line);
        rows += 1;
      }
    }
  }
}

export const xlsxExtractor = new XlsxExtractor();
