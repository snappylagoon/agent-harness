import { strToU8, zipSync } from "fflate";

import { DOCX, PPTX, XLSX } from "@agent-harness/plugin-extractors";

// Documents built in the tests from XML strings: a minimal docx, pptx and xlsx, a hand-written PDF, and zips with a header that lies.

export { DOCX, PPTX, XLSX };

export const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A zip of text entries (deflated). */
export function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, typeof data === "string" ? strToU8(data) : data])));
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/** A paragraph; `style` such as `Heading1` makes it a heading. */
export const para = (text: string, style?: string): string =>
  `<w:p>${style === undefined ? "" : `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

export const table = (rows: string[][]): string =>
  `<w:tbl>${rows.map((row) => `<w:tr>${row.map((cell) => `<w:tc>${para(cell)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;

export function docx(body: string, extra: Record<string, string | Uint8Array> = {}): Uint8Array {
  return zip({ "word/document.xml": `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`, ...extra });
}

const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const shape = (type: string | undefined, lines: string[]): string =>
  `<p:sp><p:nvSpPr><p:nvPr>${type === undefined ? "" : `<p:ph type="${type}"/>`}</p:nvPr></p:nvSpPr><p:txBody>${lines.map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;

export type SlideSpec = { title?: string; body?: string[]; notes?: string[] };

/** Slides in the order given; the part names are numbered backwards so the order has to come from the presentation. */
export function pptx(slides: SlideSpec[]): Uint8Array {
  const files: Record<string, string> = {};
  const total = slides.length;
  slides.forEach((slide, at) => {
    const n = total - at;
    const shapes = [slide.title === undefined ? "" : shape("title", [slide.title]), shape(undefined, slide.body ?? [])].join("");
    files[`ppt/slides/slide${n}.xml`] = `<p:sld ${A}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`;
    if (slide.notes !== undefined) {
      files[`ppt/slides/_rels/slide${n}.xml.rels`] = `<Relationships><Relationship Id="rId1" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/></Relationships>`;
      files[`ppt/notesSlides/notesSlide${n}.xml`] = `<p:notes ${A}><p:cSld><p:spTree>${shape("sldImg", [])}${shape("body", slide.notes)}${shape("sldNum", ["7"])}</p:spTree></p:cSld></p:notes>`;
    }
  });
  files["ppt/presentation.xml"] = `<p:presentation ${A}><p:sldIdLst>${slides.map((_, at) => `<p:sldId id="${256 + at}" r:id="rId${at + 1}"/>`).join("")}</p:sldIdLst></p:presentation>`;
  files["ppt/_rels/presentation.xml.rels"] = `<Relationships>${slides.map((_, at) => `<Relationship Id="rId${at + 1}" Type="${REL}/slide" Target="slides/slide${total - at}.xml"/>`).join("")}</Relationships>`;
  return zip(files);
}

export type SheetSpec = { name: string; rows: string[]; hidden?: boolean };

/** Sheets from raw `<c>` XML per row; shared strings are given as `strings`. */
export function xlsx(sheets: SheetSpec[], strings: string[] = []): Uint8Array {
  const files: Record<string, string> = {
    "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${sheets
      .map((sheet, at) => `<sheet name="${sheet.name}" sheetId="${at + 1}"${sheet.hidden === true ? ' state="hidden"' : ""} r:id="rId${at + 1}"/>`)
      .join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets.map((_, at) => `<Relationship Id="rId${at + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${at + 1}.xml"/>`).join("")}</Relationships>`,
    "xl/sharedStrings.xml": `<sst>${strings.map((text) => `<si><t>${text}</t></si>`).join("")}</sst>`,
  };
  sheets.forEach((sheet, at) => {
    files[`xl/worksheets/sheet${at + 1}.xml`] = `<worksheet><sheetData>${sheet.rows.map((row, index) => `<row r="${index + 1}">${row}</row>`).join("")}</sheetData></worksheet>`;
  });
  return zip(files);
}

/** A PDF written by hand: one array of content-stream lines per page, or `"image"` for a page that is only a picture. */
export function pdf(pages: (string[] | "image")[]): Uint8Array {
  const objects: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids: number[] = [];
  for (const page of pages) {
    const content = page === "image" ? "q 100 0 0 100 50 600 cm /Im0 Do Q" : page.join("\n");
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const contents = objects.length;
    let resources = "/Font << /F1 3 0 R >>";
    if (page === "image") {
      objects.push("<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 4 >>\nstream\n\u0000ÿÿ\u0000\nendstream");
      resources += ` /XObject << /Im0 ${objects.length} 0 R >>`;
    }
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R /Resources << ${resources} >> >>`);
    kids.push(objects.length);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, at) => {
    offsets.push(out.length);
    out += `${at + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Uint8Array.from(out, (char) => char.charCodeAt(0));
}

/** A line of text at a position, as a PDF content-stream operator group. */
export const pdfText = (x: number, y: number, text: string): string => `BT /F1 12 Tf ${x} ${y} Td (${text}) Tj ET`;

/** Rewrite the uncompressed size the central directory declares for every entry (the compressed data is left alone). */
export function declareSize(archive: Uint8Array, size: number): Uint8Array {
  const copy = archive.slice();
  const view = new DataView(copy.buffer);
  for (let at = 0; at + 4 <= copy.length; at++) {
    if (view.getUint32(at, true) === 0x02014b50) {
      view.setUint32(at + 24, size, true);
    }
  }
  return copy;
}
