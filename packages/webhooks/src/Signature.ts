/**
 * Standard Webhooks v1 signing (https://www.standardwebhooks.com): `signedContent = "<id>.<timestamp>.<body>"`,
 * `signature = "v1," + base64(HMAC-SHA256(key, signedContent))`. The secret is `whsec_` + base64 of 32 random
 * bytes; the HMAC key is the decoded part after the prefix.
 */

export const SECRET_PREFIX = "whsec_";
export const SIGNATURE_VERSION = "v1";
/** How far a timestamp may be from the clock when verifying, in seconds. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateSecret(): string {
  return `${SECRET_PREFIX}${toBase64(crypto.getRandomValues(new Uint8Array(32)))}`;
}

async function hmac(secret: string, content: string): Promise<string> {
  const encoded = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  const key = await crypto.subtle.importKey("raw", fromBase64(encoded), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(content));
  return toBase64(new Uint8Array(mac));
}

export async function sign(secret: string, id: string, timestampSeconds: number, body: string): Promise<string> {
  return `${SIGNATURE_VERSION},${await hmac(secret, `${id}.${timestampSeconds}.${body}`)}`;
}

/** Compares in time that does not depend on where the strings differ. */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

export type VerifyInput = {
  secret: string;
  id: string;
  /** The `webhook-timestamp` header. */
  timestamp: string;
  body: string;
  /** The `webhook-signature` header: space separated `v1,<base64>` entries. */
  signature: string;
  /** Unix seconds now; default the clock. */
  nowSeconds?: number;
  toleranceSeconds?: number;
};

/** True when the timestamp is inside the tolerance window and one `v1` entry matches. */
export async function verify(input: VerifyInput): Promise<boolean> {
  const timestamp = Number(input.timestamp);
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > (input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) {
    return false;
  }
  const expected = await sign(input.secret, input.id, timestamp, input.body);
  let matched = false;
  for (const entry of input.signature.split(" ")) {
    if (timingSafeEqual(entry, expected)) {
      matched = true;
    }
  }
  return matched;
}
