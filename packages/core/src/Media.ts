import { urlPath } from "./Base";


export const AiFileMedium = {
  Text: "text",
  Image: "image",
  Audio: "audio",
  Video: "video",
  File: "file",
} as const;
export type AiFileMedium = (typeof AiFileMedium)[keyof typeof AiFileMedium];

export type MediaType = {
  readonly mediaType: string;
  readonly medium: AiFileMedium;
  readonly format: string;
  readonly extensions: readonly string[];
  readonly aliases: readonly string[];
};

export class AiMediaTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiMediaTypeError";
  }
}

function row(
  mediaType: string,
  medium: AiFileMedium,
  format: string,
  extensions: readonly string[],
  aliases: readonly string[] = [],
): MediaType {
  return Object.freeze({ mediaType, medium, format, extensions, aliases });
}

const ROWS: readonly MediaType[] = [
  row("text/plain", AiFileMedium.Text, "txt", [".txt", ".text", ".log"]),
  row("text/markdown", AiFileMedium.Text, "md", [".md", ".markdown"], ["text/x-markdown"]),
  row("text/csv", AiFileMedium.Text, "csv", [".csv"]),
  row("text/html", AiFileMedium.Text, "html", [".html", ".htm"]),
  row("text/xml", AiFileMedium.Text, "xml", [".xml"], ["application/xml"]),
  row("application/json", AiFileMedium.Text, "json", [".json"], ["text/json"]),
  row("application/yaml", AiFileMedium.Text, "yaml", [".yaml", ".yml"], ["application/x-yaml", "text/yaml", "text/x-yaml"]),
  row("text/css", AiFileMedium.Text, "css", [".css"]),
  row("text/rtf", AiFileMedium.Text, "rtf", [".rtf"], ["application/rtf"]),
  row("image/jpeg", AiFileMedium.Image, "jpeg", [".jpg", ".jpeg"], ["image/jpg"]),
  row("image/png", AiFileMedium.Image, "png", [".png"]),
  row("image/gif", AiFileMedium.Image, "gif", [".gif"]),
  row("image/webp", AiFileMedium.Image, "webp", [".webp"]),
  row("image/heic", AiFileMedium.Image, "heic", [".heic"]),
  row("image/heif", AiFileMedium.Image, "heif", [".heif"]),
  row("audio/wav", AiFileMedium.Audio, "wav", [".wav"], ["audio/x-wav", "audio/wave", "audio/vnd.wave"]),
  row("audio/mpeg", AiFileMedium.Audio, "mp3", [".mp3"], ["audio/mp3"]),
  row("audio/aiff", AiFileMedium.Audio, "aiff", [".aiff", ".aif"], ["audio/x-aiff"]),
  row("audio/aac", AiFileMedium.Audio, "aac", [".aac"]),
  row("audio/ogg", AiFileMedium.Audio, "oga", [".ogg", ".oga"]),
  row("audio/flac", AiFileMedium.Audio, "flac", [".flac"], ["audio/x-flac"]),
  row("video/mp4", AiFileMedium.Video, "mp4", [".mp4", ".m4v"]),
  row("video/mpeg", AiFileMedium.Video, "mpeg", [".mpeg", ".mpg"]),
  row("video/quicktime", AiFileMedium.Video, "mov", [".mov"]),
  row("video/webm", AiFileMedium.Video, "webm", [".webm"]),
  row("video/x-matroska", AiFileMedium.Video, "mkv", [".mkv"]),
  row("video/x-flv", AiFileMedium.Video, "flv", [".flv"]),
  row("video/x-ms-wmv", AiFileMedium.Video, "wmv", [".wmv"]),
  row("video/3gpp", AiFileMedium.Video, "three_gp", [".3gp", ".3gpp"]),
  row("video/x-msvideo", AiFileMedium.Video, "avi", [".avi"], ["video/avi"]),
  row("application/pdf", AiFileMedium.File, "pdf", [".pdf"], ["application/x-pdf"]),
  row("application/msword", AiFileMedium.File, "doc", [".doc"]),
  row(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    AiFileMedium.File,
    "docx",
    [".docx"],
  ),
  row("application/vnd.ms-excel", AiFileMedium.File, "xls", [".xls"]),
  row("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", AiFileMedium.File, "xlsx", [".xlsx"]),
];

function buildIndex(): { byType: Map<string, MediaType>; byExtension: Map<string, MediaType> } {
  const byType = new Map<string, MediaType>();
  const byExtension = new Map<string, MediaType>();
  for (const entry of ROWS) {
    for (const spelling of [entry.mediaType, ...entry.aliases]) {
      if (byType.has(spelling)) {
        throw new Error(`media type '${spelling}' appears twice in the table`);
      }
      byType.set(spelling, entry);
    }
    for (const extension of entry.extensions) {
      if (byExtension.has(extension)) {
        throw new Error(`extension '${extension}' appears twice in the table`);
      }
      byExtension.set(extension, entry);
    }
  }
  return { byType, byExtension };
}

const INDEX = buildIndex();

export const MEDIA_TYPES: ReadonlyMap<string, MediaType> = INDEX.byType;

export function mediaTypeFor(value: string): MediaType {
  const bare = (value.split(";", 1)[0] ?? "").trim().toLowerCase();
  const found = MEDIA_TYPES.get(bare);
  if (found === undefined) {
    throw new AiMediaTypeError(`media type '${value}' is not one a provider we bind can take`);
  }
  return found;
}

function splitName(path: string): { stem: string; suffix: string } {
  const trimmed = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) {
    return { stem: name, suffix: "" };
  }
  return { stem: name.slice(0, dot), suffix: name.slice(dot) };
}

export function mediaTypeForPath(pathOrUri: string): MediaType {
  const path = pathOrUri.includes("://") ? urlPath(pathOrUri) : pathOrUri;
  const suffix = splitName(path).suffix.toLowerCase();
  const found = INDEX.byExtension.get(suffix);
  if (found === undefined) {
    throw new AiMediaTypeError(`no known media type for '${pathOrUri}' (extension '${suffix || "none"}')`);
  }
  return found;
}

export const DOCUMENT_NAME = /^[A-Za-z0-9\-()[\]]+(?: [A-Za-z0-9\-()[\]]+)*$/;
const NOT_NAME_CHARS = /[^A-Za-z0-9\-()[\]]+/g;

export function documentNameFrom(filename: string): string {
  const stem = splitName(filename).stem || filename;
  const cleaned = stem.replace(NOT_NAME_CHARS, " ").trim();
  return cleaned || "document";
}
