import { isFilePosition, type FilePosition } from "../files/FilePosition";

export type FileLinkTarget = {
  readonly path: string;
  readonly position?: FilePosition;
};

const LOCATION_FRAGMENT = /#L(\d+)(?:C(\d+))?(?:-L\d+(?:C\d+)?)?$/i;
const LOCATION_SUFFIX = /:(\d+)(?::(\d+))?$/;
const LOCAL_FILE_URL = /^file:(?:\/\/(?:localhost)?)?(\/[^/].*)$/i;
const DRIVE_PATH = /^[a-z]:\//i;

export function parseFileLink(href: string): FileLinkTarget | null {
  const match = LOCATION_FRAGMENT.exec(href) ?? LOCATION_SUFFIX.exec(href);
  const target = match === null ? href : href.slice(0, match.index);
  if (/[?#]/.test(target)) return null;

  const fileUrl = /^file:/i.test(target);
  const rawPath = fileUrl ? LOCAL_FILE_URL.exec(target)?.[1] : target;
  if (rawPath === undefined) return null;
  let path: string;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(path)) return null;
  path = path.replaceAll("\\", "/").replace(/^\/(?=[a-z]:\/)/i, "");
  const drive = DRIVE_PATH.test(path);
  if (path.startsWith("//") || (!drive && path.includes(":")) || (drive && path.slice(2).includes(":"))) return null;
  if (fileUrl && !drive && !path.startsWith("/")) return null;
  const name = path.split("/").at(-1) ?? "";
  if (name === "" || name === "." || name === "..") return null;
  // Bare names are recognized when they look like a filename or carry a source position.
  if (!path.includes("/") && !name.includes(".") && match?.[0].startsWith("#") !== true) return null;
  if (match === null) return { path };

  const position = { line: Number(match[1]), ...(match[2] === undefined ? {} : { column: Number(match[2]) }) };
  return isFilePosition(position) ? { path, position } : null;
}
