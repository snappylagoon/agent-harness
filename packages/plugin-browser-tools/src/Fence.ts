import { createHmac, randomBytes } from "node:crypto";
export interface SecretRedactor { redact(text: string): string }

export const UNTRUSTED_PAGE_CONTENT = "UNTRUSTED_PAGE_CONTENT";
const OPEN = `[${UNTRUSTED_PAGE_CONTENT}`, CLOSE = `[/${UNTRUSTED_PAGE_CONTENT}`;
const ZERO_WIDTH = "\u200b";
export const randomNonce = (): string => randomBytes(16).toString("hex");
const processSecret = randomBytes(32);
export const stableNonce = (label: string): string => createHmac("sha256", processSecret).update(label).digest("hex").slice(0, 32);

export interface FenceOptions { readonly origin: string; readonly nonce?: string; readonly nonceSource?: () => string }
const safeOrigin = (origin: string): string => origin.replace(/[^A-Za-z0-9:/.\-_\[\]@]/g, "").slice(0, 256) || "unknown";
function neutralise(text: string, nonce: string): string {
  const escaped = text.replaceAll(OPEN, `[${ZERO_WIDTH}${UNTRUSTED_PAGE_CONTENT}`).replaceAll(CLOSE, `[${ZERO_WIDTH}/${UNTRUSTED_PAGE_CONTENT}`);
  return escaped.replaceAll(nonce, `${nonce.slice(0, 1)}${ZERO_WIDTH}${nonce.slice(1)}`);
}
export function fenceUntrusted(text: string, options: FenceOptions): string {
  const nonce = options.nonce ?? (options.nonceSource ?? randomNonce)();
  if (nonce.length < 16 || !/^[A-Za-z0-9]+$/.test(nonce)) throw new Error("fence nonce too weak");
  return `${OPEN} nonce=${nonce} origin=${safeOrigin(options.origin)}] ${neutralise(text, nonce)} ${CLOSE} nonce=${nonce}]`;
}

const PAGE_KEYS = new Set(["url", "title", "name", "role", "detail"]);
export interface FenceResultOptions { readonly nonce?: string; readonly secrets?: SecretRedactor }
function originOf(url: unknown): string {
  if (typeof url !== "string") return "unknown";
  try { return new URL(url).origin; } catch { return "unknown"; }
}
export function fencePageResult<T>(view: T, options: FenceResultOptions = {}): T {
  const nonce = options.nonce ?? randomNonce();
  const origin = view !== null && typeof view === "object" && "url" in view ? originOf((view as { url: unknown }).url) : "unknown";
  const walk = (value: unknown, key: string | null): unknown => {
    if (typeof value === "string") return key !== null && PAGE_KEYS.has(key) ? fenceUntrusted(options.secrets ? options.secrets.redact(value) : value, { origin, nonce }) : value;
    if (Array.isArray(value)) return value.map(item => walk(item, key));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name)]));
    return value;
  };
  return walk(view, null) as T;
}
