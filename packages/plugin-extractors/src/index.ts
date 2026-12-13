import type { IFileExtractor } from "@agent-harness/sessions/files/Extractor";

import { docxExtractor } from "./Docx";
import { legacyOfficeExtractor } from "./Legacy";
import { pdfExtractor } from "./Pdf";
import { pptxExtractor } from "./Pptx";
import { textExtractor } from "./Text";
import { xlsxExtractor } from "./Xlsx";

export { DocxExtractor, docxExtractor, DOCX } from "./Docx";
export { LegacyOfficeExtractor, legacyOfficeExtractor } from "./Legacy";
export { PdfExtractor, pdfExtractor, PDF } from "./Pdf";
export { PptxExtractor, pptxExtractor, PPTX } from "./Pptx";
export { TextExtractor, textExtractor, decodeText, htmlToText, isTextLike } from "./Text";
export { XlsxExtractor, xlsxExtractor, XLSX, SHEET_MAX_COLUMNS, SHEET_MAX_ROWS } from "./Xlsx";

/** The extractors this package ships, to register on a `FileExtractors`: text-like, docx, pptx, xlsx, legacy Office (refused), PDF. */
export function defaultExtractors(): IFileExtractor[] {
  return [textExtractor, docxExtractor, pptxExtractor, xlsxExtractor, legacyOfficeExtractor, pdfExtractor];
}
