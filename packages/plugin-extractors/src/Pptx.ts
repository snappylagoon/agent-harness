import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction, IFileExtractor, IFileInput, IFileLimits } from "@agent-harness/sessions/files/Extractor";

import { UnitBuilder } from "./Units";
import { attrOf, child, childrenOf, descendants, parseXml, relationships, tagOf, textOfNode } from "./Xml";
import type { XNode } from "./Xml";
import { SafeZip } from "./Zip";

export const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

const NOTES_TYPE = /\/notesSlide$/;

function runText(node: XNode): string {
  const own = textOfNode(node);
  if (own !== undefined) {
    return own;
  }
  switch (tagOf(node)) {
    case "t":
      return childrenOf(node).map((kid) => textOfNode(kid) ?? "").join("");
    case "br":
      return "\n";
    case "pPr":
    case "rPr":
    case "endParaRPr":
      return "";
    default:
      return childrenOf(node).map(runText).join("");
  }
}

/** The paragraphs of a text body, one string per paragraph. */
function paragraphs(node: XNode): string[] {
  return descendants(childrenOf(node), "p")
    .map((paragraph) => runText(paragraph).trim())
    .filter((text) => text !== "");
}

/** The placeholder type of a shape (`title`, `ctrTitle`, `body`, `sldNum`, ...), or undefined for a plain shape. */
function placeholderOf(shape: XNode): string | undefined {
  const properties = child(child(shape, "nvSpPr") ?? {}, "nvPr");
  const placeholder = properties === undefined ? undefined : child(properties, "ph");
  return placeholder === undefined ? undefined : (attrOf(placeholder, "type") ?? "body");
}

/** Every shape of a slide in order, groups opened; a table frame comes out as a pseudo shape of tab-separated rows. */
function shapesOf(tree: readonly XNode[]): { placeholder: string | undefined; lines: string[] }[] {
  const out: { placeholder: string | undefined; lines: string[] }[] = [];
  const visit = (list: readonly XNode[]): void => {
    for (const node of list) {
      const tag = tagOf(node);
      if (tag === "sp") {
        const body = child(node, "txBody");
        out.push({ placeholder: placeholderOf(node), lines: body === undefined ? [] : paragraphs(body) });
      } else if (tag === "graphicFrame") {
        const rows = descendants(childrenOf(node), "tr").map((row) =>
          childrenOf(row)
            .filter((cell) => tagOf(cell) === "tc")
            .map((cell) => paragraphs(cell).join(" "))
            .join("\t"),
        );
        out.push({ placeholder: undefined, lines: rows.filter((row) => row.replace(/\t/g, "") !== "") });
      } else if (tag === "grpSp" || tag === "spTree" || tag === "cSld" || tag === "sld" || tag === "notes") {
        visit(childrenOf(node));
      }
    }
  };
  visit(tree);
  return out;
}

const TITLE = new Set(["title", "ctrTitle"]);
const NOT_NOTES = new Set(["sldImg", "sldNum", "hdr", "ftr", "dt"]);

/** PowerPoint: one slide unit per slide in presentation order: title, body text, speaker notes. */
export class PptxExtractor implements IFileExtractor {
  readonly name = "pptx";
  readonly version = "1";
  readonly worker = { module: import.meta.url, export: "pptxExtractor" };

  handles(mediaType: string): boolean {
    return mediaType === PPTX;
  }

  async extract(input: IFileInput, limits: IFileLimits): Promise<IExtraction> {
    const zip = new SafeZip(input.bytes, limits);
    const presentation = zip.readText("ppt/presentation.xml");
    if (presentation === undefined) {
      throw new FileExtractionError(FileExtractionCode.Corrupt, "not a PowerPoint file: ppt/presentation.xml is missing");
    }
    const rels = relationships(zip.readText("ppt/_rels/presentation.xml.rels"), "ppt");
    const builder = new UnitBuilder(limits, this);
    const slides = descendants(parseXml(presentation, "ppt/presentation.xml"), "sldId");
    let number = 0;
    for (const entry of slides) {
      if (builder.full) {
        break;
      }
      number += 1;
      const path = rels.get(attrOf(entry, "r:id") ?? "")?.target;
      const xml = path === undefined ? undefined : zip.readText(path);
      if (path === undefined || xml === undefined) {
        builder.warn(`slide ${number} is missing from the file`);
        continue;
      }
      const shapes = shapesOf(parseXml(xml, path));
      const titleLines = shapes.filter((shape) => shape.placeholder !== undefined && TITLE.has(shape.placeholder)).flatMap((shape) => shape.lines);
      const bodyLines = shapes.filter((shape) => shape.placeholder === undefined || !(TITLE.has(shape.placeholder) || NOT_NOTES.has(shape.placeholder))).flatMap((shape) => shape.lines);
      const notes = this.notes(zip, path);
      const title = titleLines.join(" ");
      builder.begin("slide", title === "" ? `slide ${number}` : `slide ${number}: ${title}`);
      if (title !== "") {
        builder.line(title);
      }
      bodyLines.forEach((line) => builder.line(line));
      if (notes.length > 0) {
        builder.line("Notes:");
        notes.forEach((line) => builder.line(line));
      }
    }
    return builder.finish();
  }

  private notes(zip: SafeZip, slidePath: string): string[] {
    const folder = slidePath.slice(0, slidePath.lastIndexOf("/"));
    const file = slidePath.slice(slidePath.lastIndexOf("/") + 1);
    const rels = relationships(zip.readText(`${folder}/_rels/${file}.rels`), folder);
    const target = [...rels.values()].find((rel) => NOTES_TYPE.test(rel.type))?.target;
    const xml = target === undefined ? undefined : zip.readText(target);
    if (target === undefined || xml === undefined) {
      return [];
    }
    return shapesOf(parseXml(xml, target))
      .filter((shape) => shape.placeholder !== undefined && !NOT_NOTES.has(shape.placeholder))
      .flatMap((shape) => shape.lines);
  }
}

export const pptxExtractor = new PptxExtractor();
