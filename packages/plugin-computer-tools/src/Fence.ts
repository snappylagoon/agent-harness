import { createHmac, randomBytes } from "node:crypto";
import { UNTRUSTED_SCREEN_CONTENT } from "./Names";

/** What the fence needs of the secret placeholders: the host port's `redact`. */
export interface SecretRedactor { redact(text: string): string }

/** Boundary marker text. Text read from the screen is untrusted data: every such string is wrapped in a nonce-fenced block. */
const OPEN = `[${UNTRUSTED_SCREEN_CONTENT}`, CLOSE = `[/${UNTRUSTED_SCREEN_CONTENT}`;
const ZERO_WIDTH = "\u200b";
/** Fresh random nonce: 16 random bytes as 32 hex characters. */
export const randomNonce = (): string => randomBytes(16).toString("hex");
const processSecret = randomBytes(32);
/** Nonce stable within this process for one label (for example an action id): unpredictable to a window, reproducible for the same record. */
export const stableNonce = (label: string): string => createHmac("sha256", processSecret).update(label).digest("hex").slice(0, 32);

export interface FenceOptions { readonly nonce?: string; readonly nonceSource?: () => string }
/** Escape the opening token of any boundary marker and break any occurrence of the nonce, so content cannot close or forge the fence. */
function neutralise(text: string, nonce: string): string {
  const escaped = text.replaceAll(OPEN, `[${ZERO_WIDTH}${UNTRUSTED_SCREEN_CONTENT}`).replaceAll(CLOSE, `[${ZERO_WIDTH}/${UNTRUSTED_SCREEN_CONTENT}`);
  return escaped.replaceAll(nonce, `${nonce.slice(0, 1)}${ZERO_WIDTH}${nonce.slice(1)}`);
}
export function fenceUntrusted(text: string, options: FenceOptions = {}): string {
  const nonce = options.nonce ?? (options.nonceSource ?? randomNonce)();
  if (nonce.length < 16 || !/^[A-Za-z0-9]+$/.test(nonce)) throw new Error("fence nonce too weak");
  return `${OPEN} nonce=${nonce}] ${neutralise(text, nonce)} ${CLOSE} nonce=${nonce}]`;
}

/** Screen-derived string keys of a tool result view: window title, element name, role, detail and value, process name. Ids, epochs, outcomes and refusal codes are host-generated and stay outside the fence. */
const SCREEN_KEYS = new Set(["title", "name", "role", "detail", "value", "process_name"]);
export interface FenceResultOptions { readonly nonce?: string; readonly secrets?: SecretRedactor }
/** Fence every screen-derived string of a result view (redacting registered secrets first), keeping field names and host fields as they are. */
export function fenceScreenResult<T>(view: T, options: FenceResultOptions = {}): T {
  const nonce = options.nonce ?? randomNonce();
  const walk = (value: unknown, key: string | null): unknown => {
    if (typeof value === "string") return key !== null && SCREEN_KEYS.has(key) ? fenceUntrusted(options.secrets ? options.secrets.redact(value) : value, { nonce }) : value;
    if (Array.isArray(value)) return value.map(item => walk(item, key));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name)]));
    return value;
  };
  return walk(view, null) as T;
}
