import { randomHex } from "./Primordials";

export const FENCE_OPEN = "UNTRUSTED_PAGE_CONTENT";
export const FENCE_CLOSE = "/UNTRUSTED_PAGE_CONTENT";
const NONCE_BYTES = 12;
const ORIGIN_LIMIT = 200;
const MARKER = /\[(\s*\/?\s*)UNTRUSTED_PAGE_CONTENT/gi;
const ORIGIN_UNSAFE = /[^A-Za-z0-9:/.\-_@%+~]/g;

export function neutralizeMarkers(content: string): string {
  return content.replace(MARKER, (_match, slash: string) => `(${slash}UNTRUSTED_PAGE_CONTENT`);
}

export function sanitizeOrigin(origin: string): string {
  const safe = origin.replace(ORIGIN_UNSAFE, "_").slice(0, ORIGIN_LIMIT);
  return safe === "" ? "unknown" : safe;
}

export function fenceUntrusted(content: string, origin: string, nonce: string = randomHex(NONCE_BYTES)): string {
  return `[${FENCE_OPEN} nonce=${nonce} origin=${sanitizeOrigin(origin)}]\n${neutralizeMarkers(content)}\n[${FENCE_CLOSE} nonce=${nonce}]`;
}
