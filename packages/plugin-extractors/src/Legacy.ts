import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction, IFileExtractor } from "@agent-harness/sessions/files/Extractor";

const LEGACY: Record<string, string> = {
  "application/msword": "Word .doc",
  "application/vnd.ms-powerpoint": "PowerPoint .ppt",
  "application/vnd.ms-excel": "Excel .xls",
};

/** The binary Office formats (doc, ppt, xls): named so the refusal is clear, never parsed. */
export class LegacyOfficeExtractor implements IFileExtractor {
  readonly name = "legacy-office";
  readonly version = "1";

  handles(mediaType: string): boolean {
    return mediaType in LEGACY;
  }

  async extract(input: { readonly mediaType: string }): Promise<IExtraction> {
    const what = LEGACY[input.mediaType] ?? input.mediaType;
    throw new FileExtractionError(
      FileExtractionCode.Unsupported,
      `${what} is a legacy binary format and is not read: save it as docx, pptx or xlsx`,
    );
  }
}

export const legacyOfficeExtractor = new LegacyOfficeExtractor();
