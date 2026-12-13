import { getDocumentProxy } from "unpdf";

import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction, IFileExtractor, IFileInput, IFileLimits } from "@agent-harness/sessions/files/Extractor";

import { UnitBuilder } from "./Units";

export const PDF = "application/pdf";

/** PDF text layer, one page unit per page (unpdf: pdf.js built for serverless runtimes, pure JavaScript, no native code). */
export class PdfExtractor implements IFileExtractor {
  readonly name = "pdf";
  readonly version = "1";
  readonly worker = { module: import.meta.url, export: "pdfExtractor" };

  handles(mediaType: string): boolean {
    return mediaType === PDF || mediaType === "application/x-pdf";
  }

  async extract(input: IFileInput, limits: IFileLimits): Promise<IExtraction> {
    const builder = new UnitBuilder(limits, this);
    let document: Awaited<ReturnType<typeof getDocumentProxy>>;
    try {
      document = await getDocumentProxy(new Uint8Array(input.bytes));
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "PasswordException") {
        throw new FileExtractionError(FileExtractionCode.Unsupported, "the PDF is encrypted with a password");
      }
      throw new FileExtractionError(FileExtractionCode.Corrupt, "the file is not a readable PDF");
    }
    try {
      const empty: number[] = [];
      for (let number = 1; number <= document.numPages && !builder.full; number++) {
        const page = await document.getPage(number);
        const content = await page.getTextContent();
        const text = content.items
          .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
          .join("")
          .trim();
        if (text === "") {
          empty.push(number);
          continue;
        }
        builder.begin("page", `page ${number}`);
        builder.line(text);
        page.cleanup();
      }
      if (empty.length > 0) {
        builder.warn(`no text layer on page(s) ${empty.slice(0, 20).join(", ")}${empty.length > 20 ? ", ..." : ""} (scanned images are not read)`);
      }
    } finally {
      await (document as unknown as { destroy?: () => Promise<void> }).destroy?.();
    }
    return builder.finish();
  }
}

export const pdfExtractor = new PdfExtractor();
