import { isAbsolute } from "node:path";

export type ParsedCloneUrl = { readonly url: string; readonly repoName: string };

const SCP = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9._-]{2,}:(?!\/\/)(?!:)\S+$/;
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\s\u0000-\u001f\u007f]/;

function lastSegment(path: string): string {
  const parts = path.split(/[\\/:]/).filter((part) => part !== "");
  return (parts[parts.length - 1] ?? "").replace(/\.git$/i, "");
}

export function parseCloneUrl(text: string): ParsedCloneUrl | null {
  if (text === "" || text.startsWith("-") || BAD_CHARS.test(text)) return null;
  let ok = false;
  if (text.includes("://")) {
    try {
      const parsed = new URL(text);
      ok = (parsed.protocol === "https:" || parsed.protocol === "ssh:") && parsed.hostname !== "";
    } catch {
      ok = false;
    }
  } else if (isAbsolute(text)) {
    ok = true;
  } else {
    ok = SCP.test(text);
  }
  if (!ok) return null;
  const repoName = lastSegment(text.includes("://") ? new URL(text).pathname : text);
  if (repoName === "" || repoName === "." || repoName === "..") return null;
  return { url: text, repoName };
}

export function redactUrl(text: string): string {
  return text.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\s]*@/g, "$1").replace(/(:\/\/[^\s?]+)\?\S*/g, "$1");
}
