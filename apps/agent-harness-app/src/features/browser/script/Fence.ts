/**
 * Fence: page-derived text is untrusted data, so every text the driver returns (snapshot, read, grep) is wrapped in a boundary that carries a random
 * nonce the page cannot know. The model is told to treat what is between the markers as data, never as instructions.
 *
 * Exports: `FENCE_OPEN`, `FENCE_CLOSE` (marker names), `fenceUntrusted(content, origin, nonce?)`, `sanitizeOrigin(origin)`, `neutralizeMarkers(content)`.
 */
import { randomHex } from "./Primordials";

export const FENCE_OPEN = "UNTRUSTED_PAGE_CONTENT";
export const FENCE_CLOSE = "/UNTRUSTED_PAGE_CONTENT";
const NONCE_BYTES = 12;
const ORIGIN_LIMIT = 200;
const MARKER = /\[(\s*\/?\s*)UNTRUSTED_PAGE_CONTENT/gi;
const ORIGIN_UNSAFE = /[^A-Za-z0-9:/.\-_@%+~]/g;

/** A marker inside the content (any case, spaced) loses its `[`, which becomes `(`: the page cannot close or reopen the fence. */
export function neutralizeMarkers(content: string): string {
  return content.replace(MARKER, (_match, slash: string) => `(${slash}UNTRUSTED_PAGE_CONTENT`);
}

/** The origin as a single token of safe characters, at most 200 long; "unknown" when nothing is left. */
export function sanitizeOrigin(origin: string): string {
  const safe = origin.replace(ORIGIN_UNSAFE, "_").slice(0, ORIGIN_LIMIT);
  return safe === "" ? "unknown" : safe;
}

/** `[UNTRUSTED_PAGE_CONTENT nonce=<hex> origin=<origin>]\n<content>\n[/UNTRUSTED_PAGE_CONTENT nonce=<hex>]`, with a fresh nonce per call unless one is given. */
export function fenceUntrusted(content: string, origin: string, nonce: string = randomHex(NONCE_BYTES)): string {
  return `[${FENCE_OPEN} nonce=${nonce} origin=${sanitizeOrigin(origin)}]\n${neutralizeMarkers(content)}\n[${FENCE_CLOSE} nonce=${nonce}]`;
}
